import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import net from "node:net";
import tls from "node:tls";

const CATEGORY_LABELS = Object.freeze({
  bug: "问题报错",
  feature: "功能建议",
  quality: "回答质量",
  experience: "体验不足",
});

const EMAIL_PATTERN = /^[^\s@<>",;\\]+@[^\s@<>",;\\]+\.[^\s@<>",;\\]+$/;

/**
 * Strip CR/LF/NUL to prevent SMTP header injection.
 * @param {string} value
 * @returns {string}
 */
function safeHeader(value) {
  return String(value ?? "").replace(/[\r\n\0]+/g, " ").trim();
}

/**
 * Encode a UTF-8 header value with RFC 2047 Base64 when non-ASCII is present.
 * @param {string} value
 * @returns {string}
 */
function encodeMimeHeader(value) {
  const clean = safeHeader(value);
  if (/^[\x20-\x7e]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, "utf8").toString("base64")}?=`;
}

/**
 * Wrap base64 output at 76 columns per RFC 2045.
 * @param {string} base64
 * @returns {string}
 */
function wrapBase64(base64) {
  return base64.replace(/.{1,76}/g, "$&\r\n").replace(/\r\n$/, "");
}

/**
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return String(text ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Extract bare angle-bracket address from `"Name <a@b.com>"` or `"a@b.com"`.
 * @param {string} address
 * @returns {string}
 */
export function extractEmailAddress(address) {
  const clean = safeHeader(address);
  const angle = /<([^<>]+)>/.exec(clean);
  const candidate = (angle ? angle[1] : clean).trim();
  return EMAIL_PATTERN.test(candidate) ? candidate : "";
}

/**
 * Format an RFC 5322 `From` header safely.
 * @param {string} from
 * @param {string} fallbackAddress
 * @returns {{ header: string, envelopeFrom: string }}
 */
function formatFrom(from, fallbackAddress) {
  const clean = safeHeader(from);
  const angle = /^(.*)<([^<>]+)>$/.exec(clean);
  if (angle) {
    const email = extractEmailAddress(angle[2]);
    const name = angle[1].trim().replace(/^["']|["']$/g, "");
    if (email) {
      return {
        header: name ? `${encodeMimeHeader(name)} <${email}>` : `<${email}>`,
        envelopeFrom: email,
      };
    }
  }
  const bare = extractEmailAddress(clean) || extractEmailAddress(fallbackAddress);
  return {
    header: `${encodeMimeHeader("EviMed Science 用户反馈")} <${bare}>`,
    envelopeFrom: bare,
  };
}

/**
 * Build a complete RFC 5322 + MIME message (HTML + plain text + image attachments).
 * @param {{
 *   fromHeader: string,
 *   toAddress: string,
 *   record: {
 *     id: string, userId: string, userName?: string, category: string, content: string,
 *     contact?: string, pagePath?: string, createdAt: string,
 *   },
 *   attachments?: Array<{ name: string, mime: string, bytes: Buffer }>,
 * }} options
 * @returns {string}
 */
export function buildUserFeedbackMime({ fromHeader, toAddress, record, attachments = [] }) {
  const categoryLabel = CATEGORY_LABELS[/** @type {keyof typeof CATEGORY_LABELS} */ (record.category)] ?? record.category;
  const snippet = record.content.replace(/\s+/g, " ").trim().slice(0, 42);
  const subject = `[EviMed 用户反馈][${categoryLabel}] ${snippet}${record.content.trim().length > 42 ? "…" : ""}`;
  const replyTo = extractEmailAddress(record.contact ?? "");
  const domain = extractEmailAddress(fromHeader).split("@")[1] || "evimed.local";
  const messageId = `<${record.id}.${randomBytes(6).toString("hex")}@${domain}>`;
  const mixedBoundary = `----=_EviMedMixed_${randomBytes(10).toString("hex")}`;
  const altBoundary = `----=_EviMedAlt_${randomBytes(10).toString("hex")}`;

  const plainLines = [
    "收到一条新的 EviMed Science 用户反馈：",
    "",
    `反馈编号：${record.id}`,
    `反馈类型：${categoryLabel} (${record.category})`,
    `提交用户：${record.userName || record.userId} (${record.userId})`,
    `提交时间：${record.createdAt}`,
    ...(record.pagePath ? [`来源页面：${record.pagePath}`] : []),
    ...(record.contact ? [`联系方式：${record.contact}`] : []),
    `附带截图：${attachments.length} 张`,
    "",
    "反馈详情：",
    record.content,
    "",
  ];
  const plainBody = plainLines.join("\r\n");

  const htmlBody = [
    "<!doctype html>",
    "<html lang=\"zh-CN\"><body style=\"margin:0;padding:24px;background:#f5f7fb;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif;color:#111827;\">",
    "<div style=\"max-width:640px;margin:0 auto;background:#ffffff;border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;\">",
    "<div style=\"padding:18px 24px;background:linear-gradient(135deg,#2563eb,#1d4ed8);color:#ffffff;\">",
    `<div style="font-size:12px;opacity:.9;">EviMed Science · 用户反馈通知</div>`,
    `<div style="margin-top:6px;font-size:18px;font-weight:600;">[${escapeHtml(categoryLabel)}] 新反馈待查看</div>`,
    "</div>",
    "<div style=\"padding:20px 24px;\">",
    "<table style=\"width:100%;border-collapse:collapse;font-size:13px;color:#374151;margin-bottom:16px;\">",
    `<tr><td style="padding:5px 0;color:#6b7280;width:84px;">反馈编号</td><td style="padding:5px 0;font-family:monospace;">${escapeHtml(record.id)}</td></tr>`,
    `<tr><td style="padding:5px 0;color:#6b7280;">提交用户</td><td style="padding:5px 0;">${escapeHtml(record.userName || record.userId)} <span style="color:#9ca3af;">(${escapeHtml(record.userId)})</span></td></tr>`,
    `<tr><td style="padding:5px 0;color:#6b7280;">提交时间</td><td style="padding:5px 0;">${escapeHtml(record.createdAt)}</td></tr>`,
    record.pagePath ? `<tr><td style="padding:5px 0;color:#6b7280;">来源页面</td><td style="padding:5px 0;font-family:monospace;">${escapeHtml(record.pagePath)}</td></tr>` : "",
    record.contact ? `<tr><td style="padding:5px 0;color:#6b7280;">联系方式</td><td style="padding:5px 0;font-weight:600;color:#111827;">${escapeHtml(record.contact)}</td></tr>` : "",
    `<tr><td style="padding:5px 0;color:#6b7280;">附带截图</td><td style="padding:5px 0;">${attachments.length} 张</td></tr>`,
    "</table>",
    "<div style=\"padding:14px 16px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;font-size:14px;line-height:1.65;white-space:pre-wrap;word-break:break-word;\">",
    escapeHtml(record.content),
    "</div>",
    "</div>",
    "</div>",
    "</body></html>",
  ].join("");

  /** @type {string[]} */
  const headers = [
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    `From: ${fromHeader}`,
    `To: <${toAddress}>`,
    ...(replyTo ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: ${encodeMimeHeader(subject)}`,
    "MIME-Version: 1.0",
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
  ];

  /** @type {string[]} */
  const parts = [
    `--${mixedBoundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    "",
    `--${altBoundary}`,
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(plainBody, "utf8").toString("base64")),
    `--${altBoundary}`,
    "Content-Type: text/html; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    wrapBase64(Buffer.from(htmlBody, "utf8").toString("base64")),
    `--${altBoundary}--`,
  ];

  for (const attachment of attachments) {
    const filename = safeHeader(attachment.name || "screenshot.png").replace(/["\\]/g, "_");
    const encodedName = encodeMimeHeader(filename);
    parts.push(
      `--${mixedBoundary}`,
      `Content-Type: ${safeHeader(attachment.mime)}; name="${encodedName}"`,
      `Content-Disposition: attachment; filename="${encodedName}"`,
      "Content-Transfer-Encoding: base64",
      "",
      wrapBase64(attachment.bytes.toString("base64")),
    );
  }
  parts.push(`--${mixedBoundary}--`, "");

  return `${headers.join("\r\n")}\r\n\r\n${parts.join("\r\n")}`;
}

/**
 * Minimal RFC 5321 SMTP client over Node's built-in `net` / `tls` modules.
 * @param {{
 *   host: string,
 *   port: number,
 *   secure: boolean,
 *   user?: string,
 *   pass?: string,
 *   envelopeFrom: string,
 *   envelopeTo: string,
 *   mimeMessage: string,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<void>}
 */
export async function sendSmtpMessage({
  host,
  port,
  secure,
  user = "",
  pass = "",
  envelopeFrom,
  envelopeTo,
  mimeMessage,
  timeoutMs = 15_000,
}) {
  /** @type {net.Socket | tls.TLSSocket} */
  let socket = secure
    ? tls.connect({ host, port, servername: host })
    : net.connect({ host, port });

  /** @type {string} */
  let buffer = "";
  /** @type {((value: { code: number, lines: string[] }) => void) | null} */
  let waiterResolve = null;
  /** @type {((err: Error) => void) | null} */
  let waiterReject = null;
  /** @type {Array<{ code: number, lines: string[] }>} */
  const readyResponses = [];
  /** @type {Error | null} */
  let fatalError = null;
  /** @type {string[]} */
  let currentLines = [];

  const failAll = (/** @type {Error} */ err) => {
    fatalError = fatalError ?? err;
    if (waiterReject) {
      const reject = waiterReject;
      waiterResolve = null;
      waiterReject = null;
      reject(err);
    }
  };

  /** @param {net.Socket | tls.TLSSocket} sock */
  const attachSocket = (sock) => {
    sock.setTimeout(timeoutMs, () => {
      const err = new Error(`SMTP timed out after ${timeoutMs} ms`);
      sock.destroy(err);
      failAll(err);
    });
    sock.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (;;) {
        const idx = buffer.indexOf("\r\n");
        const lfIdx = idx === -1 ? buffer.indexOf("\n") : idx;
        if (lfIdx === -1) break;
        const line = buffer.slice(0, lfIdx).replace(/\r$/, "");
        buffer = buffer.slice(idx === -1 ? lfIdx + 1 : lfIdx + 2);
        if (!line) continue;
        currentLines.push(line);
        const match = /^(\d{3})([ -])/.exec(line);
        if (match && match[2] === " ") {
          const response = { code: Number(match[1]), lines: currentLines };
          currentLines = [];
          if (waiterResolve) {
            const resolve = waiterResolve;
            waiterResolve = null;
            waiterReject = null;
            resolve(response);
          } else {
            readyResponses.push(response);
          }
        }
      }
    });
    sock.on("error", (err) => failAll(err instanceof Error ? err : new Error(String(err))));
    sock.on("close", () => failAll(new Error("SMTP connection closed unexpectedly")));
  };

  attachSocket(socket);

  const readResponse = () => new Promise((resolve, reject) => {
    if (readyResponses.length > 0) {
      resolve(readyResponses.shift());
      return;
    }
    if (fatalError) {
      reject(fatalError);
      return;
    }
    waiterResolve = resolve;
    waiterReject = reject;
  });

  /**
   * @param {string} command
   * @param {number[]} expectedCodes
   * @param {string} label A fixed operation name, never the command payload.
   */
  const sendCommand = async (command, expectedCodes, label) => {
    await new Promise((resolve, reject) => {
      socket.write(`${command}\r\n`, "utf8", (err) => (err ? reject(err) : resolve(undefined)));
    });
    const reply = await readResponse();
    if (!expectedCodes.includes(reply.code)) {
      // Never include command bytes or a server's reply: AUTH LOGIN uses the
      // credentials themselves as commands, and a relay can echo them back.
      throw new Error(`SMTP ${label} rejected (${reply.code})`);
    }
    return reply;
  };

  try {
    const greeting = await readResponse();
    if (greeting.code !== 220) {
      throw new Error(`SMTP greeting rejected (${greeting.code}): ${greeting.lines.join(" | ")}`);
    }

    const ehloDomain = extractEmailAddress(envelopeFrom).split("@")[1] || "evimed.local";
    let ehlo = await sendCommand(`EHLO ${ehloDomain}`, [250], "EHLO");
    let capabilities = ehlo.lines.join("\n").toUpperCase();

    if (!secure) {
      if (!/^250[ -]STARTTLS(?:[ \t]|$)/m.test(capabilities)) throw new Error("SMTP server does not offer STARTTLS");
      await sendCommand("STARTTLS", [220], "STARTTLS");
      socket.removeAllListeners("data");
      socket.removeAllListeners("error");
      socket.removeAllListeners("close");
      socket.removeAllListeners("timeout");
      const upgraded = tls.connect({ socket, servername: host });
      await new Promise((resolve, reject) => {
        upgraded.once("secureConnect", resolve);
        upgraded.once("error", reject);
      });
      socket = upgraded;
      buffer = "";
      currentLines = [];
      attachSocket(socket);
      ehlo = await sendCommand(`EHLO ${ehloDomain}`, [250], "EHLO");
      capabilities = ehlo.lines.join("\n").toUpperCase();
    }

    if (user && pass) {
      if (capabilities.includes("AUTH") && capabilities.includes("PLAIN")) {
        const token = Buffer.from(`\0${user}\0${pass}`, "utf8").toString("base64");
        await sendCommand(`AUTH PLAIN ${token}`, [235], "AUTH");
      } else {
        await sendCommand("AUTH LOGIN", [334], "AUTH");
        await sendCommand(Buffer.from(user, "utf8").toString("base64"), [334], "AUTH");
        await sendCommand(Buffer.from(pass, "utf8").toString("base64"), [235], "AUTH");
      }
    }

    await sendCommand(`MAIL FROM:<${envelopeFrom}>`, [250], "MAIL FROM");
    await sendCommand(`RCPT TO:<${envelopeTo}>`, [250, 251], "RCPT TO");
    await sendCommand("DATA", [354], "DATA");

    // Dot-stuff lines beginning with '.' per RFC 5321 §4.5.2.
    const normalized = mimeMessage.replace(/\r?\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
    await new Promise((resolve, reject) => {
      socket.write(`${normalized}\r\n.\r\n`, "utf8", (err) => (err ? reject(err) : resolve(undefined)));
    });
    const dataReply = await readResponse();
    if (dataReply.code !== 250) {
      throw new Error(`SMTP DATA rejected (${dataReply.code})`);
    }

    await sendCommand("QUIT", [221], "QUIT").catch(() => {});
  } finally {
    socket.destroy();
  }
}

/**
 * High-level mailer that forwards submitted user feedback to the configured
 * recipient mailbox. There is no built-in recipient (B2-9): with none set the mailer is unconfigured and the feedback is
 * only kept.
 */
export class UserFeedbackMailer {
  /**
   * @param {{
   *   toEmail?: string,
   *   smtpHost?: string,
   *   smtpPort?: number,
   *   smtpSecure?: boolean,
   *   smtpUser?: string,
   *   smtpPass?: string,
   *   from?: string,
   *   timeoutMs?: number,
   *   transport?: typeof sendSmtpMessage,
   * }} [options]
   */
  constructor(options = {}) {
    this.toEmail = extractEmailAddress(options.toEmail ?? "") || "";
    this.smtpHost = safeHeader(options.smtpHost ?? "");
    this.smtpSecure = options.smtpSecure !== undefined ? Boolean(options.smtpSecure) : Number(options.smtpPort ?? 465) === 465;
    this.smtpPort = Number.isSafeInteger(options.smtpPort) && Number(options.smtpPort) > 0
      ? Number(options.smtpPort)
      : (this.smtpSecure ? 465 : 587);
    this.smtpUser = safeHeader(options.smtpUser ?? "");
    this.smtpPass = String(options.smtpPass ?? "");
    this.from = safeHeader(options.from ?? "");
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.transport = options.transport ?? sendSmtpMessage;
  }

  get configured() {
    const sender = extractEmailAddress(this.from) || extractEmailAddress(this.smtpUser);
    return Boolean(this.smtpHost && this.toEmail && sender);
  }

  /**
   * @param {any} record
   * @param {Array<{ name: string, mime: string, bytes: Buffer }>} [attachments]
   * @returns {Promise<{ status: 'sent' | 'unconfigured' | 'failed', to: string, error?: string }>}
   */
  async sendFeedback(record, attachments = []) {
    if (!this.configured) {
      return {
        status: "unconfigured",
        to: this.toEmail,
        error: "Feedback mail is not configured (set OPEN_SCIENCE_USER_FEEDBACK_TO_EMAIL, OPEN_SCIENCE_SMTP_HOST, OPEN_SCIENCE_SMTP_USER, OPEN_SCIENCE_SMTP_PASS).",
      };
    }
    const { header: fromHeader, envelopeFrom } = formatFrom(this.from, this.smtpUser);
    const mimeMessage = buildUserFeedbackMime({
      fromHeader,
      toAddress: this.toEmail,
      record,
      attachments,
    });
    try {
      await this.transport({
        host: this.smtpHost,
        port: this.smtpPort,
        secure: this.smtpSecure,
        user: this.smtpUser,
        pass: this.smtpPass,
        envelopeFrom,
        envelopeTo: this.toEmail,
        mimeMessage,
        timeoutMs: this.timeoutMs,
      });
      return { status: "sent", to: this.toEmail };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { status: "failed", to: this.toEmail, error: message.slice(0, 500) };
    }
  }
}
