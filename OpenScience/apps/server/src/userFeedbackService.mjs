import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { migrateProductStore, productTime } from "./productPersistence.mjs";
import { HttpError } from "./security.mjs";

export const USER_FEEDBACK_CATEGORIES = Object.freeze(["bug", "feature", "quality", "experience"]);
export const USER_FEEDBACK_STATUSES = Object.freeze(["open", "reviewing", "resolved", "closed"]);
export const USER_FEEDBACK_EMAIL = "liupeng@sentumhealth.com";

export const MAX_USER_FEEDBACK_CONTENT = 4_000;
export const MAX_USER_FEEDBACK_CONTACT = 200;
export const MAX_USER_FEEDBACK_PAGE_PATH = 200;
export const MAX_USER_FEEDBACK_OPERATOR_NOTE = 2_000;
export const MAX_USER_FEEDBACK_ATTACHMENTS = 3;
export const MAX_USER_FEEDBACK_ATTACHMENT_BYTES = 4 * 1024 * 1024;

const SAFE_ID = /^[A-Za-z0-9_-]{4,80}$/;
const DATA_URL_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=\s]+)$/i;

/**
 * Inspect magic bytes rather than trusting client-supplied MIME types.
 * @param {Buffer} bytes
 * @returns {{ mime: string, ext: string } | null}
 */
export function detectImageFormat(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) {
    return { mime: "image/png", ext: "png" };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: "image/jpeg", ext: "jpg" };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
    && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) {
    return { mime: "image/gif", ext: "gif" };
  }
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return { mime: "image/webp", ext: "webp" };
  }
  return null;
}

/**
 * @param {unknown} raw
 * @param {string} label
 * @returns {string}
 */
function requireSafeId(raw, label) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!SAFE_ID.test(value)) throw new HttpError(400, "user_feedback_invalid", `Invalid ${label}.`);
  return value;
}

/**
 * @param {unknown} raw
 * @param {number} maxLength
 * @param {boolean} required
 * @param {string} field
 * @returns {string}
 */
function cleanText(raw, maxLength, required, field) {
  if (raw == null) {
    if (required) throw new HttpError(400, "user_feedback_invalid", `Missing ${field}.`);
    return "";
  }
  if (typeof raw !== "string") throw new HttpError(400, "user_feedback_invalid", `Invalid ${field}.`);
  const value = raw.replace(/\0/g, "").trim();
  if (required && !value) throw new HttpError(400, "user_feedback_invalid", `Missing ${field}.`);
  if (value.length > maxLength) throw new HttpError(400, "user_feedback_invalid", `${field} exceeds ${maxLength} characters.`);
  return value;
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function sanitizeAttachmentName(raw) {
  if (typeof raw !== "string") return "screenshot";
  const cleaned = path.basename(raw.replace(/\0/g, "").trim()).slice(0, 120);
  return cleaned || "screenshot";
}

/**
 * @param {unknown} raw
 * @returns {Array<{ id: string, name: string, mime: string, ext: string, bytes: Buffer }>}
 */
function parseAttachments(raw) {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, "user_feedback_attachment_invalid", "Attachments must be an array.");
  if (raw.length > MAX_USER_FEEDBACK_ATTACHMENTS) {
    throw new HttpError(400, "user_feedback_attachment_invalid", `At most ${MAX_USER_FEEDBACK_ATTACHMENTS} attachments are allowed.`);
  }
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new HttpError(400, "user_feedback_attachment_invalid", "Invalid attachment object.");
    }
    const dataUrl = typeof (/** @type {any} */ (entry)).dataUrl === "string" ? (/** @type {any} */ (entry)).dataUrl.trim() : "";
    const match = DATA_URL_PATTERN.exec(dataUrl);
    if (!match) throw new HttpError(400, "user_feedback_attachment_invalid", "Attachment must be a base64 image data URL.");
    const base64 = match[1].replace(/\s+/g, "");
    const estimatedBytes = Math.floor((base64.length * 3) / 4);
    if (estimatedBytes <= 0 || estimatedBytes > MAX_USER_FEEDBACK_ATTACHMENT_BYTES + 16) {
      throw new HttpError(400, "user_feedback_attachment_invalid", "Attachment exceeds size limit.");
    }
    const bytes = Buffer.from(base64, "base64");
    if (bytes.length === 0 || bytes.length > MAX_USER_FEEDBACK_ATTACHMENT_BYTES) {
      throw new HttpError(400, "user_feedback_attachment_invalid", "Attachment exceeds size limit.");
    }
    const detected = detectImageFormat(bytes);
    if (!detected) throw new HttpError(400, "user_feedback_attachment_invalid", "Unsupported image binary format.");
    const name = sanitizeAttachmentName((/** @type {any} */ (entry)).name || `screenshot-${index + 1}.${detected.ext}`);
    return {
      id: `att_${randomBytes(8).toString("hex")}`,
      name,
      mime: detected.mime,
      ext: detected.ext,
      bytes,
    };
  });
}

/**
 * @param {any} row
 */
function formatRecord(row) {
  const attachments = Array.isArray(row.attachments)
    ? row.attachments.map((/** @type {any} */ item) => ({
      id: String(item.id ?? ""),
      name: String(item.name ?? "screenshot"),
      mime: String(item.mime ?? "image/png"),
      size: Number(item.size ?? 0),
    }))
    : [];
  return {
    id: String(row.id),
    userId: String(row.user_id ?? row.userId),
    userName: String(row.user_name ?? row.userName ?? ""),
    category: String(row.category),
    content: String(row.content),
    contact: String(row.contact ?? ""),
    pagePath: String(row.page_path ?? row.pagePath ?? ""),
    attachments,
    status: String(row.status ?? "open"),
    operatorNote: String(row.operator_note ?? row.operatorNote ?? ""),
    handledBy: row.handled_by ?? row.handledBy ?? null,
    emailStatus: String(row.email_status ?? row.emailStatus ?? "pending"),
    emailError: String(row.email_error ?? row.emailError ?? ""),
    emailSentAt: typeof row.emailSentAt === "string" ? row.emailSentAt : productTime(row.email_sent_at),
    createdAt: typeof row.createdAt === "string" ? row.createdAt : (productTime(row.created_at) ?? new Date().toISOString()),
    updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : (productTime(row.updated_at) ?? new Date().toISOString()),
  };
}

/**
 * Durable user feedback store: writes to `evimed_product.user_feedback` when
 * PostgreSQL is configured and falls back to an atomic JSON file under
 * `<dataDir>/.openscience/user-feedback/` when no database is attached.
 */
export class UserFeedbackService {
  /**
   * @param {{ dataDir: string, database?: any | null, mailer?: import("./userFeedbackMailer.mjs").UserFeedbackMailer | null, now?: () => Date }} options
   */
  constructor({ dataDir, database = null, mailer = null, now = () => new Date() }) {
    this.dataDir = dataDir;
    this.database = database;
    this.mailer = mailer;
    this.now = now;
    this.rootDir = path.join(dataDir, ".openscience", "user-feedback");
    this.recordsFile = path.join(this.rootDir, "records.json");
    this.attachmentsDir = path.join(this.rootDir, "attachments");
    this.fileQueue = Promise.resolve();
  }

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  #withFileLock(task) {
    const run = this.fileQueue.then(task, task);
    this.fileQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  /** @returns {Promise<any[]>} */
  async #readFileRecords() {
    try {
      const raw = await readFile(this.recordsFile, "utf8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "ENOENT") return [];
      throw error;
    }
  }

  /** @param {any[]} records */
  async #writeFileRecords(records) {
    await mkdir(this.rootDir, { recursive: true });
    const temp = `${this.recordsFile}.${randomBytes(6).toString("hex")}.tmp`;
    await writeFile(temp, `${JSON.stringify(records, null, 2)}\n`, "utf8");
    await rename(temp, this.recordsFile);
  }

  /**
   * @param {string} feedbackId
   * @param {string} attachmentId
   * @param {string} ext
   */
  #attachmentPath(feedbackId, attachmentId, ext) {
    const safeFeedbackId = requireSafeId(feedbackId, "feedback id");
    const safeAttachmentId = requireSafeId(attachmentId, "attachment id");
    if (!/^(?:png|jpg|webp|gif)$/.test(ext)) {
      throw new HttpError(400, "user_feedback_attachment_invalid", "Invalid attachment extension.");
    }
    const target = path.resolve(this.attachmentsDir, safeFeedbackId, `${safeAttachmentId}.${ext}`);
    const root = path.resolve(this.attachmentsDir);
    if (!target.startsWith(`${root}${path.sep}`)) {
      throw new HttpError(400, "user_feedback_attachment_invalid", "Attachment path escapes storage root.");
    }
    return target;
  }

  /**
   * @param {{ id: string, name?: string }} user
   * @param {Record<string, any>} input
   */
  async submit(user, input) {
    if (!user?.id || typeof user.id !== "string") {
      throw new HttpError(401, "unauthorized", "Authentication required.");
    }
    const category = typeof input?.category === "string" ? input.category.trim() : "";
    if (!USER_FEEDBACK_CATEGORIES.includes(category)) {
      throw new HttpError(400, "user_feedback_invalid", "Unsupported feedback category.");
    }
    const content = cleanText(input?.content, MAX_USER_FEEDBACK_CONTENT, true, "content");
    const contact = cleanText(input?.contact, MAX_USER_FEEDBACK_CONTACT, false, "contact");
    const pagePath = cleanText(input?.pagePath, MAX_USER_FEEDBACK_PAGE_PATH, false, "pagePath");
    const parsedAttachments = parseAttachments(input?.attachments);

    const id = `ufb_${randomBytes(10).toString("hex")}`;
    const timestamp = this.now().toISOString();
    const userName = cleanText(user.name ?? "", 200, false, "userName");
    const attachmentMeta = parsedAttachments.map((item) => ({
      id: item.id,
      name: item.name,
      mime: item.mime,
      ext: item.ext,
      size: item.bytes.length,
    }));

    const feedbackAttachmentDir = path.resolve(this.attachmentsDir, id);
    if (parsedAttachments.length > 0) {
      await mkdir(feedbackAttachmentDir, { recursive: true });
      for (const item of parsedAttachments) {
        const dest = this.#attachmentPath(id, item.id, item.ext);
        await writeFile(dest, item.bytes);
      }
    }

    const initialEmailStatus = this.mailer?.configured ? "pending" : "unconfigured";
    const initialEmailError = this.mailer?.configured ? "" : "SMTP 未配置，反馈已保存至后台";

    try {
      let created;
      if (this.database) {
        await migrateProductStore(this.database);
        const result = await this.database.query(
          `INSERT INTO evimed_product.user_feedback
            (id, user_id, user_name, category, content, contact, page_path, attachments, status, operator_note, email_status, email_error, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,'open','',$9,$10,$11,$11)
           RETURNING *`,
          [id, user.id, userName, category, content, contact, pagePath, JSON.stringify(attachmentMeta), initialEmailStatus, initialEmailError, timestamp],
        );
        created = formatRecord(result.rows[0]);
      } else {
        const record = {
          id,
          userId: user.id,
          userName,
          category,
          content,
          contact,
          pagePath,
          attachments: attachmentMeta,
          status: "open",
          operatorNote: "",
          handledBy: null,
          emailStatus: initialEmailStatus,
          emailError: initialEmailError,
          emailSentAt: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        await this.#withFileLock(async () => {
          const all = await this.#readFileRecords();
          all.unshift(record);
          await this.#writeFileRecords(all);
        });
        created = formatRecord(record);
      }

      if (this.mailer?.configured) {
        void this.#deliverEmail(created, parsedAttachments.map((item) => ({
          name: item.name,
          mime: item.mime,
          bytes: item.bytes,
        }))).catch(() => {});
      }
      return created;
    } catch (error) {
      if (parsedAttachments.length > 0) {
        await rm(feedbackAttachmentDir, { recursive: true, force: true }).catch(() => {});
      }
      throw error;
    }
  }

  /**
   * @param {string} userId
   * @param {{ limit?: number }} [options]
   */
  async listMine(userId, { limit = 50 } = {}) {
    const bound = Math.min(100, Math.max(1, Number.isSafeInteger(limit) ? limit : 50));
    if (this.database) {
      await migrateProductStore(this.database);
      const [rowsResult, countResult] = await Promise.all([
        this.database.query(
          `SELECT * FROM evimed_product.user_feedback
            WHERE user_id = $1
            ORDER BY created_at DESC, id DESC
            LIMIT $2`,
          [userId, bound],
        ),
        this.database.query(
          `SELECT count(*)::integer AS total FROM evimed_product.user_feedback WHERE user_id = $1`,
          [userId],
        ),
      ]);
      return {
        items: rowsResult.rows.map(formatRecord),
        total: Number(countResult.rows[0]?.total ?? 0),
      };
    }

    const all = await this.#readFileRecords();
    const mine = all
      .filter((item) => item.userId === userId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    return {
      items: mine.slice(0, bound).map(formatRecord),
      total: mine.length,
    };
  }

  /**
   * @param {{ status?: string | null, category?: string | null, q?: string | null, limit?: number }} [options]
   */
  async listAll({ status = null, category = null, q = null, limit = 50 } = {}) {
    const bound = Math.min(200, Math.max(1, Number.isSafeInteger(limit) ? limit : 50));
    const statusFilter = status && USER_FEEDBACK_STATUSES.includes(status) ? status : null;
    const categoryFilter = category && USER_FEEDBACK_CATEGORIES.includes(category) ? category : null;
    const queryText = typeof q === "string" ? q.trim() : "";

    if (this.database) {
      await migrateProductStore(this.database);
      /** @type {string[]} */
      const where = [];
      /** @type {any[]} */
      const values = [];
      if (statusFilter) {
        values.push(statusFilter);
        where.push(`status = $${values.length}`);
      }
      if (categoryFilter) {
        values.push(categoryFilter);
        where.push(`category = $${values.length}`);
      }
      if (queryText) {
        values.push(`%${queryText}%`);
        const idx = values.length;
        where.push(`(content ILIKE $${idx} OR contact ILIKE $${idx} OR user_name ILIKE $${idx} OR user_id ILIKE $${idx} OR operator_note ILIKE $${idx})`);
      }
      const clause = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
      const listValues = [...values, bound];
      const [rowsResult, totalResult, countsResult] = await Promise.all([
        this.database.query(
          `SELECT * FROM evimed_product.user_feedback ${clause} ORDER BY created_at DESC, id DESC LIMIT $${listValues.length}`,
          listValues,
        ),
        this.database.query(
          `SELECT count(*)::integer AS total FROM evimed_product.user_feedback ${clause}`,
          values,
        ),
        this.database.query(
          `SELECT status, count(*)::integer AS count FROM evimed_product.user_feedback GROUP BY status`,
        ),
      ]);
      const counts = { open: 0, reviewing: 0, resolved: 0, closed: 0, all: 0 };
      for (const row of countsResult.rows) {
        const key = String(row.status);
        const count = Number(row.count ?? 0);
        if (key in counts) /** @type {any} */ (counts)[key] = count;
        counts.all += count;
      }
      return {
        items: rowsResult.rows.map(formatRecord),
        total: Number(totalResult.rows[0]?.total ?? 0),
        counts,
      };
    }

    const all = (await this.#readFileRecords())
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    const counts = { open: 0, reviewing: 0, resolved: 0, closed: 0, all: all.length };
    for (const item of all) {
      if (item.status in counts) /** @type {any} */ (counts)[item.status] += 1;
    }
    const needle = queryText.toLowerCase();
    const filtered = all.filter((item) => {
      if (statusFilter && item.status !== statusFilter) return false;
      if (categoryFilter && item.category !== categoryFilter) return false;
      if (needle) {
        const haystack = `${item.content} ${item.contact} ${item.userName} ${item.userId} ${item.operatorNote}`.toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
    return {
      items: filtered.slice(0, bound).map(formatRecord),
      total: filtered.length,
      counts,
    };
  }

  /**
   * @param {string} id
   * @param {{ id: string, name?: string }} operatorUser
   * @param {{ status?: unknown, operatorNote?: unknown }} patch
   */
  async updateStatus(id, operatorUser, patch) {
    const feedbackId = requireSafeId(id, "feedback id");
    const hasStatus = patch && Object.prototype.hasOwnProperty.call(patch, "status") && patch.status !== undefined;
    const hasNote = patch && Object.prototype.hasOwnProperty.call(patch, "operatorNote") && patch.operatorNote !== undefined;
    if (!hasStatus && !hasNote) {
      throw new HttpError(400, "user_feedback_invalid", "Nothing to update.");
    }
    const nextStatus = hasStatus ? String(patch.status).trim() : null;
    if (nextStatus !== null && !USER_FEEDBACK_STATUSES.includes(nextStatus)) {
      throw new HttpError(400, "user_feedback_invalid", "Unsupported feedback status.");
    }
    const nextNote = hasNote ? cleanText(patch.operatorNote, MAX_USER_FEEDBACK_OPERATOR_NOTE, false, "operatorNote") : null;
    const timestamp = this.now().toISOString();
    const handler = String(operatorUser.name || operatorUser.id || "operator").slice(0, 200);

    if (this.database) {
      await migrateProductStore(this.database);
      const result = await this.database.query(
        `UPDATE evimed_product.user_feedback
            SET status = COALESCE($2, status),
                operator_note = COALESCE($3, operator_note),
                handled_by = $4,
                updated_at = $5
          WHERE id = $1
          RETURNING *`,
        [feedbackId, nextStatus, nextNote, handler, timestamp],
      );
      if (result.rowCount !== 1) throw new HttpError(404, "user_feedback_not_found", "Feedback not found.");
      return formatRecord(result.rows[0]);
    }

    return this.#withFileLock(async () => {
      const all = await this.#readFileRecords();
      const target = all.find((item) => item.id === feedbackId);
      if (!target) throw new HttpError(404, "user_feedback_not_found", "Feedback not found.");
      if (nextStatus !== null) target.status = nextStatus;
      if (nextNote !== null) target.operatorNote = nextNote;
      target.handledBy = handler;
      target.updatedAt = timestamp;
      await this.#writeFileRecords(all);
      return formatRecord(target);
    });
  }

  /**
   * @param {string} feedbackId
   * @param {string} attachmentId
   * @param {{ id: string }} viewer
   * @param {{ isOperator: boolean }} access
   * @returns {Promise<{ mime: string, name: string, bytes: Buffer }>}
   */
  async readAttachment(feedbackId, attachmentId, viewer, { isOperator }) {
    const safeFeedbackId = requireSafeId(feedbackId, "feedback id");
    const safeAttachmentId = requireSafeId(attachmentId, "attachment id");
    /** @type {any} */
    let rawRecord = null;
    if (this.database) {
      await migrateProductStore(this.database);
      const result = await this.database.query(
        `SELECT id, user_id, attachments FROM evimed_product.user_feedback WHERE id = $1`,
        [safeFeedbackId],
      );
      rawRecord = result.rows[0] ?? null;
    } else {
      const all = await this.#readFileRecords();
      rawRecord = all.find((item) => item.id === safeFeedbackId) ?? null;
    }
    if (!rawRecord) throw new HttpError(404, "user_feedback_not_found", "Feedback not found.");
    const ownerId = String(rawRecord.user_id ?? rawRecord.userId ?? "");
    if (!isOperator && ownerId !== viewer.id) {
      throw new HttpError(403, "user_feedback_forbidden", "Not allowed to view this feedback attachment.");
    }
    const list = Array.isArray(rawRecord.attachments) ? rawRecord.attachments : [];
    const meta = list.find((/** @type {any} */ item) => item?.id === safeAttachmentId);
    if (!meta) throw new HttpError(404, "user_feedback_not_found", "Attachment not found.");
    const ext = typeof meta.ext === "string" ? meta.ext : meta.mime === "image/jpeg" ? "jpg" : meta.mime === "image/webp" ? "webp" : meta.mime === "image/gif" ? "gif" : "png";
    const filePath = this.#attachmentPath(safeFeedbackId, safeAttachmentId, ext);
    let bytes;
    try {
      bytes = await readFile(filePath);
    } catch (error) {
      if (/** @type {any} */ (error)?.code === "ENOENT") {
        throw new HttpError(404, "user_feedback_not_found", "Attachment file missing.");
      }
      throw error;
    }
    return {
      mime: String(meta.mime ?? "application/octet-stream"),
      name: String(meta.name ?? `${safeAttachmentId}.${ext}`),
      bytes,
    };
  }

  /**
   * Persist email delivery outcome back onto the feedback record.
   * @param {string} id
   * @param {{ emailStatus: string, emailError: string, emailSentAt: string | null }} outcome
   */
  async #recordEmailOutcome(id, { emailStatus, emailError, emailSentAt }) {
    if (this.database) {
      await migrateProductStore(this.database);
      const result = await this.database.query(
        `UPDATE evimed_product.user_feedback
            SET email_status = $2,
                email_error = $3,
                email_sent_at = COALESCE($4, email_sent_at)
          WHERE id = $1
          RETURNING *`,
        [id, emailStatus, emailError.slice(0, 500), emailSentAt],
      );
      return result.rows[0] ? formatRecord(result.rows[0]) : null;
    }
    return this.#withFileLock(async () => {
      const all = await this.#readFileRecords();
      const target = all.find((item) => item.id === id);
      if (!target) return null;
      target.emailStatus = emailStatus;
      target.emailError = emailError.slice(0, 500);
      if (emailSentAt) target.emailSentAt = emailSentAt;
      await this.#writeFileRecords(all);
      return formatRecord(target);
    });
  }

  /**
   * @param {any} record
   * @param {Array<{ name: string, mime: string, bytes: Buffer }>} attachments
   */
  async #deliverEmail(record, attachments) {
    if (!this.mailer) return null;
    const outcome = await this.mailer.sendFeedback(record, attachments);
    const sentAt = outcome.status === "sent" ? this.now().toISOString() : null;
    return this.#recordEmailOutcome(record.id, {
      emailStatus: outcome.status,
      emailError: outcome.error ?? "",
      emailSentAt: sentAt,
    });
  }

  /**
   * Operator-triggered email resend (for example after configuring SMTP or
   * recovering from a transient relay error).
   * @param {string} id
   */
  async resendEmail(id) {
    const safeFeedbackId = requireSafeId(id, "feedback id");
    /** @type {any} */
    let rawRecord = null;
    if (this.database) {
      await migrateProductStore(this.database);
      const result = await this.database.query(
        `SELECT * FROM evimed_product.user_feedback WHERE id = $1`,
        [safeFeedbackId],
      );
      rawRecord = result.rows[0] ?? null;
    } else {
      const all = await this.#readFileRecords();
      rawRecord = all.find((item) => item.id === safeFeedbackId) ?? null;
    }
    if (!rawRecord) throw new HttpError(404, "user_feedback_not_found", "Feedback not found.");
    const record = formatRecord(rawRecord);
    /** @type {Array<{ name: string, mime: string, bytes: Buffer }>} */
    const loadedAttachments = [];
    const rawAttachments = Array.isArray(rawRecord.attachments) ? rawRecord.attachments : [];
    for (const meta of rawAttachments) {
      if (!meta?.id) continue;
      const ext = typeof meta.ext === "string" ? meta.ext : meta.mime === "image/jpeg" ? "jpg" : meta.mime === "image/webp" ? "webp" : meta.mime === "image/gif" ? "gif" : "png";
      try {
        const bytes = await readFile(this.#attachmentPath(safeFeedbackId, String(meta.id), ext));
        loadedAttachments.push({ name: String(meta.name ?? `${meta.id}.${ext}`), mime: String(meta.mime ?? "image/png"), bytes });
      } catch {
        // Missing attachment file on disk should not block sending the feedback text.
      }
    }
    const updated = await this.#deliverEmail(record, loadedAttachments);
    return updated ?? record;
  }
}
