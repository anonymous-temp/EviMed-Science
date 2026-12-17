import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { execFile, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import tls from "node:tls";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";

import { UserFeedbackService, detectImageFormat } from "../src/userFeedbackService.mjs";
import { sendSmtpMessage, UserFeedbackMailer } from "../src/userFeedbackMailer.mjs";
import { createUserFeedbackRoutes, userFeedbackRoutePattern } from "../src/userFeedbackRoutes.mjs";
import { HttpError, sendJson } from "../src/security.mjs";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const TINY_PNG_DATA_URL = `data:image/png;base64,${TINY_PNG.toString("base64")}`;

async function startFixture(t, { mailer = null, businessRateLimitsEnabled = true } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "evimed-user-feedback-"));
  t.after(() => rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const service = new UserFeedbackService({ dataDir, mailer });
  const users = new Map([
    ["alice", { id: "alice", name: "Alice" }],
    ["bob", { id: "bob", name: "Bob" }],
    ["ops", { id: "ops", name: "Operator" }],
  ]);
  const routes = createUserFeedbackRoutes({
    service,
    businessRateLimitsEnabled,
    context: async (req) => {
      const id = String(req.headers["x-test-user"] ?? "");
      const user = users.get(id);
      if (!user) throw new HttpError(401, "unauthorized", "Authentication required.");
      return { user, project: { id: "default" } };
    },
    isOperator: (user) => user.id === "ops",
  });
  const server = createServer(async (req, res) => {
    try {
      const handled = await routes(req, res);
      if (!handled) sendJson(res, 404, { error: { code: "not_found", message: "Not found." } });
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: { code: error.code, message: error.message } });
        return;
      }
      sendJson(res, 500, { error: { code: "internal_error", message: String(error) } });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = /** @type {import("node:net").AddressInfo} */ (server.address());
  return { baseUrl: `http://127.0.0.1:${address.port}`, service };
}

test("detectImageFormat verifies magic bytes and rejects plain text", () => {
  assert.deepEqual(detectImageFormat(TINY_PNG), { mime: "image/png", ext: "png" });
  assert.equal(detectImageFormat(Buffer.from("not actually an image file")), null);
});

test("the business switch relaxes feedback frequency without bypassing authentication or validation", async (t) => {
  const { baseUrl } = await startFixture(t, { businessRateLimitsEnabled: false });
  const submit = (user, content) => fetch(`${baseUrl}/api/user-feedback`, { method: "POST", headers: { "content-type": "application/json", "x-test-user": user }, body: JSON.stringify({ category: "bug", content }) });
  for (let i = 0; i < 11; i++) assert.equal((await submit("alice", `Problem ${i}`)).status, 201);
  assert.equal((await submit("unknown", "Problem")).status, 401);
  assert.equal((await submit("alice", "")).status, 400);
});

test("userFeedbackRoutePattern normalizes all feedback endpoints", () => {
  assert.equal(userFeedbackRoutePattern("/api/user-feedback"), "/api/user-feedback");
  assert.equal(userFeedbackRoutePattern("/api/user-feedback/mine"), "/api/user-feedback/mine");
  assert.equal(userFeedbackRoutePattern("/api/user-feedback/ufb_1234/attachments/att_5678"), "/api/user-feedback/:id/attachments/:attachmentId");
  assert.equal(userFeedbackRoutePattern("/api/ops/user-feedback"), "/api/ops/user-feedback");
  assert.equal(userFeedbackRoutePattern("/api/ops/user-feedback/ufb_1234"), "/api/ops/user-feedback/:id");
  assert.equal(userFeedbackRoutePattern("/api/ops/user-feedback/ufb_1234/resend-email"), "/api/ops/user-feedback/:id/resend-email");
  assert.equal(userFeedbackRoutePattern("/api/other"), null);
});

test("users submit feedback with screenshots, view their own records, and operators triage all feedback", async (t) => {
  const { baseUrl } = await startFixture(t);

  // Alice submits feedback with one PNG screenshot and optional contact.
  const submitRes = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({
      category: "bug",
      content: "点击导出按钮后页面没有响应。",
      contact: "alice@example.com",
      pagePath: "/app/home",
      attachments: [{ name: "反馈截图.png", dataUrl: TINY_PNG_DATA_URL }],
    }),
  });
  assert.equal(submitRes.status, 201);
  const created = (await submitRes.json()).data;
  assert.equal(created.category, "bug");
  assert.equal(created.status, "open");
  assert.equal(created.attachments.length, 1);
  assert.equal(created.attachments[0].mime, "image/png");

  // Bob submits a different feedback item.
  const bobRes = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "bob" },
    body: JSON.stringify({
      category: "feature",
      content: "希望支持批量导出参考文献。",
    }),
  });
  assert.equal(bobRes.status, 201);

  // Alice sees only her own feedback in /mine.
  const aliceMine = await (await fetch(`${baseUrl}/api/user-feedback/mine`, { headers: { "x-test-user": "alice" } })).json();
  assert.equal(aliceMine.data.total, 1);
  assert.equal(aliceMine.data.items[0].id, created.id);

  // Attachment access: owner succeeds, unrelated non-operator is forbidden, operator succeeds.
  const attUrl = `${baseUrl}/api/user-feedback/${created.id}/attachments/${created.attachments[0].id}`;
  const ownerImg = await fetch(attUrl, { headers: { "x-test-user": "alice" } });
  assert.equal(ownerImg.status, 200);
  assert.equal(ownerImg.headers.get("content-type"), "image/png");
  assert.match(ownerImg.headers.get("content-disposition"), /filename\*=UTF-8''%E5%8F%8D%E9%A6%88%E6%88%AA%E5%9B%BE\.png/);
  assert.deepEqual(Buffer.from(await ownerImg.arrayBuffer()), TINY_PNG);

  const bobImg = await fetch(attUrl, { headers: { "x-test-user": "bob" } });
  assert.equal(bobImg.status, 403);

  const opsImg = await fetch(attUrl, { headers: { "x-test-user": "ops" } });
  assert.equal(opsImg.status, 200);

  // Non-operator cannot read or update /api/ops/user-feedback.
  const aliceOps = await fetch(`${baseUrl}/api/ops/user-feedback`, { headers: { "x-test-user": "alice" } });
  assert.equal(aliceOps.status, 403);
  const alicePatch = await fetch(`${baseUrl}/api/ops/user-feedback/${created.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({ status: "resolved" }),
  });
  assert.equal(alicePatch.status, 403);

  // Operator lists, filters, and updates Alice's feedback.
  const opsList = await (await fetch(`${baseUrl}/api/ops/user-feedback?category=bug`, { headers: { "x-test-user": "ops" } })).json();
  assert.equal(opsList.data.total, 1);
  assert.equal(opsList.data.counts.all, 2);
  assert.equal(opsList.data.counts.open, 2);

  const patchRes = await fetch(`${baseUrl}/api/ops/user-feedback/${created.id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json", "x-test-user": "ops" },
    body: JSON.stringify({ status: "resolved", operatorNote: "已在最新版本修复，感谢反馈！" }),
  });
  assert.equal(patchRes.status, 200);
  const updated = (await patchRes.json()).data;
  assert.equal(updated.status, "resolved");
  assert.equal(updated.operatorNote, "已在最新版本修复，感谢反馈！");

  // Alice sees the updated status and operator reply in /mine.
  const aliceMineAfter = await (await fetch(`${baseUrl}/api/user-feedback/mine`, { headers: { "x-test-user": "alice" } })).json();
  assert.equal(aliceMineAfter.data.items[0].status, "resolved");
  assert.equal(aliceMineAfter.data.items[0].operatorNote, "已在最新版本修复，感谢反馈！");
});

test("rejects spoofed image payloads, >3 attachments, and invalid categories", async (t) => {
  const { baseUrl } = await startFixture(t);

  const forged = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({
      category: "bug",
      content: "假图片",
      attachments: [{ name: "fake.png", dataUrl: `data:image/png;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}` }],
    }),
  });
  assert.equal(forged.status, 400);
  assert.equal((await forged.json()).error.code, "user_feedback_attachment_invalid");

  const tooMany = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({
      category: "experience",
      content: "超过三张截图",
      attachments: [
        { dataUrl: TINY_PNG_DATA_URL },
        { dataUrl: TINY_PNG_DATA_URL },
        { dataUrl: TINY_PNG_DATA_URL },
        { dataUrl: TINY_PNG_DATA_URL },
      ],
    }),
  });
  assert.equal(tooMany.status, 400);
  assert.equal((await tooMany.json()).error.code, "user_feedback_attachment_invalid");

  const badCategory = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({ category: "other", content: "无效分类" }),
  });
  assert.equal(badCategory.status, 400);
  assert.equal((await badCategory.json()).error.code, "user_feedback_invalid");
});

test("SMTP refuses a relay without STARTTLS before sending credentials or feedback", async (t) => {
  const commands = [];
  const server = net.createServer((socket) => {
    socket.write("220 mock-smtp.local ESMTP ready\r\n");
    let pending = "";
    socket.on("data", (chunk) => {
      pending += chunk.toString("utf8");
      let end;
      while ((end = pending.indexOf("\r\n")) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        commands.push(line);
        if (line.startsWith("EHLO ")) socket.write("250-mock-smtp.local\r\n250 AUTH PLAIN LOGIN\r\n");
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  await assert.rejects(sendSmtpMessage({
    host: "127.0.0.1", port, secure: false, user: "fixture-user", pass: "fixture-password",
    envelopeFrom: "sender@example.test", envelopeTo: "recipient@example.test", mimeMessage: "private feedback",
  }), /does not offer STARTTLS/);
  assert.equal(commands.length, 1);
  assert.match(commands[0], /^EHLO /);
});

test("SMTP authentication errors never include a password or a relay's echo", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "evimed-smtp-tls-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const keyPath = path.join(dir, "fixture.key");
  const certPath = path.join(dir, "fixture.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyPath,
    "-out", certPath, "-days", "1", "-subj", "/CN=localhost",
    "-addext", "subjectAltName=IP:127.0.0.1"], { stdio: "ignore" });
  const server = tls.createServer({ key: await readFile(keyPath), cert: await readFile(certPath) }, (socket) => {
    socket.write("220 mock-smtp.local ESMTP ready\r\n");
    let pending = "", stage = 0;
    socket.on("data", (chunk) => {
      pending += chunk.toString("utf8");
      let end;
      while ((end = pending.indexOf("\r\n")) !== -1) {
        const line = pending.slice(0, end);
        pending = pending.slice(end + 2);
        if (line.startsWith("EHLO ")) socket.write("250-mock-smtp.local\r\n250 AUTH LOGIN\r\n");
        else if (line === "AUTH LOGIN") { stage = 1; socket.write("334 VXNlcm5hbWU6\r\n"); }
        else if (stage === 1) { stage = 2; socket.write("334 UGFzc3dvcmQ6\r\n"); }
        else if (stage === 2) { stage = 3; socket.write(`535 rejected ${line}\r\n`); }
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const childCode = `
    import { sendSmtpMessage } from ${JSON.stringify(new URL("../src/userFeedbackMailer.mjs", import.meta.url).href)};
    try {
      await sendSmtpMessage({ host: "127.0.0.1", port: ${port}, secure: true,
        user: "fixture-user", pass: "fixture-password", envelopeFrom: "sender@example.test",
        envelopeTo: "recipient@example.test", mimeMessage: "private feedback" });
      process.exitCode = 1;
    } catch (error) { console.log(error.message); }
  `;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", childCode], {
    env: { ...process.env, NODE_EXTRA_CA_CERTS: certPath },
  });
  assert.match(stdout, /SMTP AUTH rejected \(535\)/);
  assert.doesNotMatch(stdout, /fixture-password/);
  assert.doesNotMatch(stdout, new RegExp(Buffer.from("fixture-password").toString("base64")));
});

test("submitting feedback automatically sends an SMTP email with screenshot attachment to liupeng@sentumhealth.com and supports operator resend", async (t) => {
  /** @type {Array<{ envelopeFrom: string, envelopeTo: string, mimeMessage: string }>} */
  const received = [];
  const mailer = new UserFeedbackMailer({
    toEmail: "liupeng@sentumhealth.com",
    smtpHost: "smtp.example.test",
    smtpPort: 465,
    smtpSecure: true,
    smtpUser: "noreply@sentumhealth.com",
    smtpPass: "fixture-password",
    transport: async (options) => { received.push(options); },
  });
  const { baseUrl } = await startFixture(t, { mailer });

  const submitRes = await fetch(`${baseUrl}/api/user-feedback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-user": "alice" },
    body: JSON.stringify({
      category: "quality",
      content: "文献引用格式希望默认支持 GB/T 7714。",
      contact: "alice@hospital.org",
      pagePath: "/app/home",
      attachments: [{ name: "ref.png", dataUrl: TINY_PNG_DATA_URL }],
    }),
  });
  assert.equal(submitRes.status, 201);
  const created = (await submitRes.json()).data;

  // Wait for async non-blocking SMTP delivery.
  const deadline = Date.now() + 3_000;
  while (received.length === 0 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(received.length, 1);
  assert.equal(received[0].envelopeFrom, "noreply@sentumhealth.com");
  assert.equal(received[0].envelopeTo, "liupeng@sentumhealth.com");
  assert.match(received[0].mimeMessage, /To: <liupeng@sentumhealth\.com>/);
  assert.match(received[0].mimeMessage, /Reply-To: <alice@hospital\.org>/);
  assert.match(received[0].mimeMessage, /Content-Type: image\/png; name="ref\.png"/);
  assert.ok(received[0].mimeMessage.replace(/\r\n/g, "").includes(TINY_PNG.toString("base64")));

  // Ops sees emailStatus === "sent" and can trigger resend-email.
  let opsRes;
  while (Date.now() < deadline) {
    opsRes = await (await fetch(`${baseUrl}/api/ops/user-feedback`, { headers: { "x-test-user": "ops" } })).json();
    if (opsRes.data.items[0].emailStatus === "sent") break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(opsRes?.data.items[0].emailStatus, "sent");
  assert.ok(opsRes.data.items[0].emailSentAt);

  const nonOpsResend = await fetch(`${baseUrl}/api/ops/user-feedback/${created.id}/resend-email`, {
    method: "POST",
    headers: { "x-test-user": "alice" },
  });
  assert.equal(nonOpsResend.status, 403);

  const opsResend = await fetch(`${baseUrl}/api/ops/user-feedback/${created.id}/resend-email`, {
    method: "POST",
    headers: { "x-test-user": "ops" },
  });
  assert.equal(opsResend.status, 200);
  assert.equal(received.length, 2);
});
