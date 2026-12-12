import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { SOURCE_API_FORMATS, SOURCE_TEXT_SAMPLE_BYTES, sourceFileFormat, sourceFormatRoute, sourceReadRoute } from "@evimed/domain";
import { DEEPSEEK_OCR_MAX_UPLOAD_BYTES, DEEPSEEK_OCR_REVISION } from "./deepseekOcr.mjs";
import { ocrPagesToText } from "./documentOcrText.mjs";
import { HttpError } from "./security.mjs";

/**
 * The document reader: a byte-exact local read for everything that is text,
 * DeepSeek's OCR tool (`deepseekOcr.mjs`) and the intake container's own reading
 * of PDF, Word, slides and workbooks (`documentLocalReader.mjs`) for the formats
 * `@evimed/domain` routes to `api`, and — for a file none of these takes — the
 * engine's own parsers, when the caller hands one in.
 *
 * Where a file is read is `sourceReadRoute`'s answer (`@evimed/domain`): its
 * name, corrected by its bytes where the name cannot know. No file is refused
 * here for what it is called. A file nothing reads answers
 * `source_format_unsupported`, which the ingestion worker turns into a document
 * kept as an original with no text and every other caller (a pasted link, a
 * public page's file) reports as it is.
 *
 * Which reader goes first is `FORMAT_READERS` (2026-12-12, when DeepSeek's OCR
 * replaced the parser team's parsing API):
 *
 * - A PDF and a picture are recognised (`text_recognition`); a PDF the OCR could
 *   not give is read from its text layer in the intake container, as before.
 * - A DOCX, PPTX, XLSX or XLSM is read from the file itself first: its own text,
 *   exactly, and free. A DOCX or PPTX the container could not read, or in which it
 *   found no text (pictures of pages pasted into a Word file), is then recognised
 *   with `rich_layout_recognition` — never `text_recognition`, whose direct
 *   extraction of a Word file returned one of two pages empty (recorded
 *   2026-12-12, test/fixtures/deepseek-ocr). A workbook has no other reader.
 * - A legacy DOC or PPT is recognised with `rich_layout_recognition`; nothing in
 *   the image opens one safely.
 *
 * What the OCR wrote becomes the text page by page (`documentOcrText.mjs`): the
 * layout prefixes taken out, simple tables as pipe tables, a page map whose
 * truncated pages say so. The extractor names the reader that gave the text
 * (`deepseek-ocr` with its purpose, or `evimed-local-reader`, `local` when it was
 * read first and `local-fallback` with the OCR's failure when it stood in).
 *
 * A recognition is booked to whoever the caller names (`spend`); a call that
 * names nobody is not metered and is counted as such by the OCR client. For a
 * caller that names a payer and does not ask for the text alone (`textOnly`),
 * a document read on this route is also given its bibliographic metadata by one
 * model call over its first and last pages (`documentMetadata.mjs`): a label,
 * never evidence, and never a reason the parse fails.
 *
 * The result keeps protocol v1 — `{protocolVersion, extractor, units, summary,
 * facts, methods, text, pageMap?, metadata?}` — so nothing downstream changes
 * when the reader does.
 */

/**
 * How each format the domain sends to `api` is read. `ocr`: the recognition purpose, when DeepSeek reads it at all.
 * `local`: `first` (the file itself, then the OCR), `fallback` (after the OCR failed) or `only`.
 * @type {Readonly<Record<string, Readonly<{ ocr?: "text_recognition" | "rich_layout_recognition", local?: "first" | "fallback" | "only" }>>>}
 */
export const FORMAT_READERS = Object.freeze({
  pdf: Object.freeze({ ocr: "text_recognition", local: "fallback" }),
  docx: Object.freeze({ local: "first", ocr: "rich_layout_recognition" }),
  pptx: Object.freeze({ local: "first", ocr: "rich_layout_recognition" }),
  xlsx: Object.freeze({ local: "only" }),
  xlsm: Object.freeze({ local: "only" }),
  doc: Object.freeze({ ocr: "rich_layout_recognition" }),
  ppt: Object.freeze({ ocr: "rich_layout_recognition" }),
  ...Object.fromEntries(["jpg", "jpeg", "png", "bmp", "gif", "webp", "tif", "tiff"].map((format) => [format, Object.freeze({ ocr: "text_recognition" })])),
});
for (const format of SOURCE_API_FORMATS) {
  if (!Object.hasOwn(FORMAT_READERS, format)) throw new Error(`No reader is named for the format ${format}.`);
}

const SUMMARY_FALLBACK = "The source contains no extractable text.";
/** The intake container's failures, as the reader's own codes: a container that is not there, or one that could not read the file. */
const LOCAL_FAILURES = Object.freeze({
  document_local_read_unavailable: [503, "source_parser_unavailable", "The intake container could not read the document."],
  document_local_read_refused: [422, "source_parser_document_unreadable", "The intake container could not read text out of this document."],
  document_local_read_invalid: [422, "source_parser_document_unreadable", "The intake container could not read text out of this document."],
  document_local_read_unsupported: [415, "source_format_unsupported", "The intake container does not read this format."],
});

/** @param {number} status @param {string} code @param {string} message */
function parserError(status, code, message) {
  return new HttpError(status, code, message);
}

const canceled = () => parserError(409, "source_parser_canceled", "Document parsing was canceled.");

/** A local reader's failure as the reader's own error. @param {any} error */
function localFailure(error) {
  const known = LOCAL_FAILURES[/** @type {keyof typeof LOCAL_FAILURES} */ (String(error?.code ?? ""))] ?? LOCAL_FAILURES.document_local_read_unavailable;
  return parserError(Number(known[0]), String(known[1]), String(known[2]));
}

/** What a parse covered: a unit per page when pages arrived, one unit for the
 *  whole document until then. A truncated page is a failed unit: the source says
 *  it was read in part. @param {string} text @param {any[] | undefined} pageMap */
function pageUnits(text, pageMap) {
  if (pageMap?.length) {
    return pageMap.map((entry) => ({ id: `page-${entry.page}`, unitType: "page",
      status: entry.status === "ok" ? "extracted" : entry.status === "empty" ? "no_content" : "failed", itemIds: [] }));
  }
  return [{ id: "document", unitType: "segment", status: text.trim() ? "extracted" : "no_content", itemIds: [] }];
}

/** @param {string} text */
function leadingSummary(text) {
  return text.replace(/\s+/g, " ").trim().slice(0, 500) || SUMMARY_FALLBACK;
}

/** What the engine's parsers made of a file is named apart from the readers above; the capture keys its text by this. */
const ENGINE_EXTRACTOR = Object.freeze({ name: "openviking-parse", version: "1.0.0", parser: "engine" });

/**
 * Text as the file wrote it. UTF-8 first; a CSV saved by Excel on a Chinese
 * Windows machine is GB18030, and decoding it as UTF-8 would store replacement
 * characters where every drug name was. Anything neither decodes as keeps the
 * UTF-8 reading with replacement characters rather than failing the source.
 * @param {Uint8Array} bytes */
function decodeText(bytes) {
  for (const encoding of ["utf-8", "gb18030"]) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { /* next encoding */ }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * @typedef {{ caller: any, purpose: string }} ParseSpend who a recognition is booked to (`reserveGatewaySpend`'s caller) and under
 *   which usage purpose
 * @typedef {(file: { name: string, bytes: Buffer, signal?: AbortSignal }) => Promise<{ text?: string }>} EngineParser
 */

export class DocumentParserClient {
  /**
   * @param {{ ocr?: { enabled: boolean, recognize: Function, probe: Function, status: Function, stats: Function } | null,
   *   metadata?: { write: (input: { text: string, spend: ParseSpend, signal?: AbortSignal }) => Promise<Record<string, string | string[]> | undefined> } | null,
   *   localReader?: { read: Function } | null, maxTextBytes?: number, maxUploadBytes?: number, chunkChars?: number,
   *   report?: (code: string, fields?: Record<string, unknown>) => void }} [config]
   */
  constructor({ ocr = null, metadata = null, localReader = null, maxTextBytes = 16 * 1024 * 1024, maxUploadBytes = DEEPSEEK_OCR_MAX_UPLOAD_BYTES,
    chunkChars = 8_000, report = () => {} } = {}) {
    if (![maxTextBytes, maxUploadBytes, chunkChars].every(Number.isSafeInteger) || maxTextBytes < 1024 || maxUploadBytes < 1024 || chunkChars < 256) {
      throw new TypeError("Document parser limits are invalid.");
    }
    /** DeepSeek's OCR (`createDeepSeekOcr`); null where none is composed. */
    this.ocr = ocr;
    /** The bibliographic label's writer (`createDocumentMetadataWriter`); null writes none. */
    this.metadata = metadata;
    /** The intake container's reader for PDF, Word, slides and workbooks; null where there is no controller. */
    this.localReader = localReader;
    this.maxTextBytes = maxTextBytes;
    this.maxUploadBytes = Math.min(maxUploadBytes, DEEPSEEK_OCR_MAX_UPLOAD_BYTES);
    this.chunkChars = chunkChars;
    this.report = report;
    /** @type {Map<string, number>} outcome|code -> count, for the operator's counter */
    this.counts = new Map();
    /** @type {string | null} */
    this.lastFailure = null;
  }

  /** Whether pictures and scans can be read: the OCR has a key to ask with. */
  get configured() { return Boolean(this.ocr?.enabled); }

  /** Attach the local reader once the intake controller exists. @param {{read:Function}|null} reader */
  useLocalReader(reader) { this.localReader = reader; }

  /** @param {string} outcome @param {string} [code] */
  #count(outcome, code = "") {
    const key = `${outcome}|${code}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
  }

  /**
   * Parse a file the ingestion worker already resolved inside the project. Its
   * bytes are read once, without following a link, and checked against the
   * digest the source was registered under.
   *
   * `engine` reads a file neither the local reader nor the OCR takes — the
   * engine's own parsers, bound by the caller to the account and the document —
   * and answers `{ text }`. Without one such a file is `source_format_unsupported`.
   * @param {{path:string,mimeType?:string,sha256:string,sourceId?:string,signal?:AbortSignal,engine?:EngineParser|null,spend?:ParseSpend|null,textOnly?:boolean}} input
   */
  async parse(input) {
    if (input.signal?.aborted) throw canceled();
    const filename = path.basename(String(input.path ?? ""));
    // Known by name, before a byte is read: a recording can be gigabytes.
    if (sourceFormatRoute(filename) === "media") throw parserError(415, "source_format_unsupported", "Nothing here reads audio or video.");
    const handle = await fsp.open(input.path, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    let bytes;
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw parserError(400, "source_format_unsupported", "The source is not a regular file.");
      // The first bytes say where the file is read when its name cannot, and so which limit it is held to. Read at
      // a position of their own, they leave the whole-file read below where it starts.
      const sample = Buffer.alloc(Math.min(stat.size, SOURCE_TEXT_SAMPLE_BYTES));
      await handle.read(sample, 0, sample.length, 0);
      const route = sourceReadRoute(filename, sample);
      // Nothing to read it with is the answer whatever its size: a file no parser here takes is not made readable by
      // being split.
      if (route === "engine" && typeof input.engine !== "function") throw parserError(415, "source_format_unsupported", "Nothing here parses this document format.");
      const limit = route === "local" ? this.maxTextBytes : this.maxUploadBytes;
      if (stat.size > limit) throw parserError(413, "source_parser_input_too_large", "The source exceeds the parser's size limit.");
      bytes = await handle.readFile();
    } finally { await handle.close(); }
    return this.parseBytes({ bytes, filename, mediaType: input.mimeType, sha256: input.sha256, signal: input.signal, engine: input.engine, spend: input.spend,
      textOnly: input.textOnly });
  }

  /**
   * Parse bytes that never became a file — the entry point for a caller that
   * holds a download in memory (contract X2), and the one path the knowledge base
   * and the public-page reader share. `engine` and `spend` as for `parse`.
   * `textOnly` asks for the text and not the bibliographic metadata: what a
   * picture in a post or a result's own Word file is read with.
   * @param {{bytes:Uint8Array,filename:string,mediaType?:string,sha256?:string,signal?:AbortSignal,engine?:EngineParser|null,spend?:ParseSpend|null,textOnly?:boolean}} input
   */
  async parseBytes({ bytes, filename, mediaType = "application/octet-stream", sha256 = "", signal = undefined, engine = null, spend = null, textOnly = false }) {
    if (signal?.aborted) throw canceled();
    if (!(bytes instanceof Uint8Array)) throw new TypeError("Document bytes are required.");
    const name = path.basename(String(filename ?? "")).trim();
    if (!name || name.length > 255 || name.includes("\0")) throw parserError(400, "source_format_unsupported", "The document needs a file name.");
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (sha256 && String(sha256).toLowerCase() !== digest) {
      throw parserError(409, "source_changed", "The document bytes do not match the digest they were registered under.");
    }
    let route = sourceReadRoute(name, bytes);
    if (route === "media") throw parserError(415, "source_format_unsupported", "Nothing here reads audio or video.");
    if (route === "local") {
      if (bytes.byteLength > this.maxTextBytes) throw parserError(413, "source_parser_input_too_large", "The text source exceeds its size limit.");
      const text = decodeText(bytes);
      // A NUL past the sampled prefix: not text after all, and nothing PostgreSQL could hold.
      if (!text.includes("\0")) return this.#localText(text);
      route = "engine";
    }
    if (route === "engine") return this.#engineText({ bytes, name, engine, signal });
    const format = sourceFileFormat(name);
    const plan = FORMAT_READERS[format];
    if (!plan) throw parserError(415, "source_format_unsupported", "Nothing here parses this document format.");
    if (bytes.byteLength > this.maxUploadBytes) throw parserError(413, "source_parser_payload_too_large", "The document exceeds the parser's upload limit.");
    const request = { bytes, name, format, mediaType: String(mediaType || "application/octet-stream"), sha256: digest, spend, signal };
    /** @type {any} */
    let result;
    try {
      result = await this.#read(plan, request);
    } catch (error) {
      if (signal?.aborted) throw canceled();
      const code = String(/** @type {any} */ (error)?.code ?? "unknown");
      this.#count("failed", code);
      this.lastFailure = code;
      throw error;
    }
    if (!textOnly && spend && this.metadata && result.text.trim()) {
      const metadata = await this.metadata.write({ text: result.text, spend, signal });
      if (metadata) {
        result.metadata = metadata;
        if (typeof metadata.abstract === "string") result.summary = metadata.abstract.slice(0, 16_000);
      }
    }
    return result;
  }

  /**
   * One document through its readers, in the order its format names.
   * @param {(typeof FORMAT_READERS)[string]} plan
   * @param {{ bytes: Uint8Array, name: string, format: string, mediaType: string, sha256: string, spend: ParseSpend | null, signal?: AbortSignal }} request
   */
  async #read(plan, request) {
    if (plan.local === "first" || plan.local === "only") {
      /** @type {any} */
      let firstFailure = null;
      try {
        const local = await this.#readLocal(request);
        // A Word file or a deck with no text of its own may be pictures of pages: those are the OCR's to read.
        if (String(local.text ?? "").trim() || plan.local === "only" || !plan.ocr || !this.configured) {
          this.#count("local");
          return this.#localResult(local, null);
        }
        this.#count("local_empty");
      } catch (error) {
        if (request.signal?.aborted) throw canceled();
        firstFailure = localFailure(error);
        this.#count("local_failed", String(/** @type {any} */ (error)?.code ?? "unknown"));
        if (plan.local === "only" || !plan.ocr || !this.configured) throw firstFailure;
      }
      return this.#recognize(/** @type {NonNullable<typeof plan.ocr>} */ (plan.ocr), request, firstFailure?.code ?? "local_no_text");
    }
    /** @type {any} */
    let failure;
    if (!plan.ocr) throw parserError(415, "source_format_unsupported", "Nothing here parses this document format.");
    if (this.configured) {
      try {
        return await this.#recognize(plan.ocr, request, null);
      } catch (error) {
        if (request.signal?.aborted) throw canceled();
        failure = error;
      }
    } else {
      failure = parserError(503, "source_parser_unconfigured", "Document OCR needs the deployment's DeepSeek key.");
    }
    // The OCR could not give this document: read its text layer from its own bytes where that is possible. The failure
    // that stands if that fails too is the OCR's, which is the one an operator can act on.
    if (plan.local === "fallback" && this.localReader) {
      try {
        const local = await this.#readLocal(request);
        this.#count("local_fallback", String(failure?.code ?? "unknown"));
        try { this.report("document_parser_local_fallback", { code: failure?.code, format: request.format }); } catch { /* a report never fails a parse */ }
        return this.#localResult(local, String(failure?.code ?? "unknown"));
      } catch (localError) {
        if (request.signal?.aborted) throw canceled();
        this.#count("local_failed", String(/** @type {any} */ (localError)?.code ?? "unknown"));
      }
    }
    throw failure;
  }

  /** @param {{ bytes: Uint8Array, name: string, format: string, sha256: string, signal?: AbortSignal }} request */
  async #readLocal({ bytes, name, format, sha256, signal }) {
    if (!this.localReader) throw Object.assign(new Error("No intake container is composed."), { code: "document_local_read_unavailable" });
    return this.localReader.read({ bytes, name, sha256, format, signal });
  }

  /**
   * The OCR's reading as the protocol-v1 result.
   * @param {"text_recognition" | "rich_layout_recognition"} purpose
   * @param {{ bytes: Uint8Array, name: string, format: string, mediaType: string, spend: ParseSpend | null, signal?: AbortSignal }} request
   * @param {string | null} after why the file itself was not enough, when it was read first
   */
  async #recognize(purpose, { bytes, name, format, mediaType, spend, signal }, after) {
    const ocr = /** @type {NonNullable<typeof this.ocr>} */ (this.ocr);
    const answer = await ocr.recognize({ bytes, filename: name, format, mediaType, purpose, spend, signal });
    const { text, pageMap } = ocrPagesToText(answer.pages, { layout: purpose === "rich_layout_recognition" });
    if (text.length > this.maxTextBytes) throw parserError(502, "source_parser_response_too_large", "Parser full text exceeded its limit.");
    const truncated = pageMap.filter((entry) => entry.status === "truncated").length;
    this.#count(text.trim() ? "ocr" : "ocr_empty", purpose);
    this.lastFailure = null;
    return {
      protocolVersion: 1,
      extractor: {
        name: "deepseek-ocr", version: DEEPSEEK_OCR_REVISION, parser: "ocr", purpose, pageCount: answer.pageCount,
        ...(answer.requestId ? { requestId: answer.requestId } : {}),
        ...(truncated ? { truncatedPages: truncated } : {}),
        ...(after ? { after } : {}),
      },
      units: pageUnits(text, pageMap),
      summary: leadingSummary(text),
      facts: [],
      methods: [],
      text,
      ...(pageMap.length ? { pageMap } : {}),
    };
  }

  /**
   * What the intake container read from the original bytes, as the same protocol-v1 result.
   * @param {{ text: string, pageMap?: any[], version?: string, partial?: { read: number, of: number } }} read
   * @param {string | null} fallbackFor the OCR's failure the read stood in for; null when the file was read first
   */
  #localResult(read, fallbackFor) {
    const text = String(read.text ?? "");
    if (text.length > this.maxTextBytes) throw parserError(502, "source_parser_response_too_large", "Parser full text exceeded its limit.");
    const units = pageUnits(text, read.pageMap);
    // Pages the container did not get to are failed units, so the source says it was read in part.
    if (read.partial && read.pageMap) {
      for (let page = read.partial.read + 1; page <= Math.min(read.partial.of, read.partial.read + 1000); page += 1) {
        units.push({ id: `page-${page}`, unitType: "page", status: "failed", itemIds: [] });
      }
    }
    return {
      protocolVersion: 1,
      extractor: { name: "evimed-local-reader", version: String(read.version ?? "1.1.0").slice(0, 40),
        ...(fallbackFor ? { parser: "local-fallback", fallbackFor } : { parser: "local" }) },
      units,
      summary: leadingSummary(text),
      facts: [],
      methods: [],
      text,
      ...(read.pageMap?.length ? { pageMap: read.pageMap } : {}),
    };
  }

  /** @param {string} text @param {Record<string, string>} [extractor] the file's own text, decoded */
  #localText(text, extractor = { name: "plain-text", version: "1.0.0", parser: "local" }) {
    const units = [];
    for (let offset = 0, index = 1; offset < text.length; offset += this.chunkChars, index += 1) {
      units.push({ id: `chunk-${index}`, unitType: "chunk", status: "extracted", itemIds: [] });
    }
    if (!units.length) units.push({ id: "chunk-1", unitType: "chunk", status: "no_content", itemIds: [] });
    return { protocolVersion: 1, extractor, units, summary: leadingSummary(text), facts: [], methods: [], text };
  }

  /**
   * A file neither reader above takes, read by the engine's own parsers: an
   * archive, an e-book, a web page, a legacy workbook, a binary with a name
   * nobody listed. The text is the Markdown the engine wrote — what a quotation
   * of such a document is checked against — and never the file's own bytes, so a
   * NUL in it is dropped: nothing a quotation could match, and nothing
   * PostgreSQL can hold.
   *
   * `source_format_unsupported` when there is no engine to ask;
   * `source_original_engine_failed` when the engine was asked and did not
   * answer with a reading. Neither is retried here. The limit is the one any
   * parser is sent a file under.
   * @param {{bytes:Uint8Array,name:string,engine:EngineParser|null,signal?:AbortSignal}} input
   */
  async #engineText({ bytes, name, engine, signal }) {
    if (typeof engine !== "function") throw parserError(415, "source_format_unsupported", "Nothing here parses this document format.");
    if (bytes.byteLength > this.maxUploadBytes) throw parserError(413, "source_parser_payload_too_large", "The document exceeds the parser's upload limit.");
    let parsed;
    try {
      parsed = await engine({ name, bytes: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), signal });
    } catch {
      if (signal?.aborted) throw canceled();
      throw parserError(502, "source_original_engine_failed", "The engine's parsers could not read the document.");
    }
    const text = String(parsed?.text ?? "").replaceAll("\0", "");
    if (text.length > this.maxTextBytes) throw parserError(502, "source_parser_response_too_large", "Parser full text exceeded its limit.");
    this.#count("engine");
    return this.#localText(text, { ...ENGINE_EXTRACTOR });
  }

  /**
   * Whether DeepSeek accepts the key and the account can pay, asked without a
   * document and without a charge (`GET /user/balance`, cached for a few minutes).
   * @returns {Promise<{ auth: string, balance: string }>}
   */
  async probe() {
    if (!this.ocr) return { auth: "unknown", balance: "unknown" };
    return this.ocr.probe();
  }

  /** What an operator reads; never throws and holds no secret. */
  status() {
    return {
      configured: this.configured,
      localReader: Boolean(this.localReader),
      lastFailure: this.lastFailure,
      ...(this.ocr ? { ocr: this.ocr.status() } : {}),
    };
  }

  /** The counts as `{ outcome, code, value }` rows for a counter. */
  counters() {
    return [...this.counts].map(([key, value]) => {
      const [outcome, code] = key.split("|");
      return { outcome, code: code || "none", value };
    });
  }
}
