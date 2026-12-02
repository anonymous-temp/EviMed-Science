import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { attachmentDisposition, HttpError, mimeFor, readJson, sendJson } from "./security.mjs";
import { assertClientProject } from "./internalProjects.mjs";

const ID = /^rt-[a-z0-9]{8,24}$/;
const PREFIX = "/api/research-teams";
const DOWNLOAD = /^\/api\/projects\/([^/]+)\/research-teams\/([^/]+)\/(files\/raw|archive)$/;
const DOWNLOAD_EXTENSIONS = new Set([".csv", ".json", ".png", ".svg", ".jpg", ".jpeg", ".pdf", ".docx", ".xlsx"]);

/** @param {string} filename */
function downloadType(filename) {
  const ext = path.extname(filename).toLowerCase();
  if (ext === ".md") return "text/markdown; charset=utf-8";
  if (ext === ".py" || ext === ".r") return "text/plain; charset=utf-8";
  return DOWNLOAD_EXTENSIONS.has(ext) ? mimeFor(filename) : "application/octet-stream";
}

/** @param {string} filename @param {string} type @param {number} size */
function downloadHeaders(filename, type, size) {
  const disposition = attachmentDisposition(filename);
  const ascii = /^attachment; filename="([^"]+)"$/.exec(disposition)?.[1];
  const encoded = ascii && encodeURIComponent(ascii).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return {
    "Content-Disposition": encoded ? `${disposition}; filename*=UTF-8''${encoded}` : disposition,
    "Content-Type": type,
    "Content-Length": String(size),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox",
  };
}

/**
 * `/api/research-teams`: 「虚拟课题组」 on 主动科研.
 *
 *   GET  /api/research-teams?projectId=…                      { data: { available, evidenceCards, teams: [summary] } }
 *   POST /api/research-teams?projectId=…                      { title, kind, watch?, requestId, materials? } → 202 { data: summary }
 *   GET  /api/research-teams/:id?projectId=…                  { data: summary + notebook (read and labelled) + roundList }
 *   GET  /api/research-teams/:id/file?projectId=…&path=…      { data: { path, text } }  a text file under research/<id>/
 *   GET  /api/research-teams/:id/files/raw?projectId=…&path=…  file attachment
 *   GET  /api/research-teams/:id/archive?projectId=…          ZIP attachment
 *   POST /api/research-teams/:id/pause|resume|stop|restart?projectId=…
 *   POST /api/research-teams/:id/note?projectId=…             { text, context? }   the person's words to the team (context: { kind, id, label })
 *   POST /api/research-teams/:id/question?projectId=…         { text }   修改研究问题
 *   POST /api/research-teams/:id/rename?projectId=…           { name }   the name on the page; empty for the question
 *   POST /api/research-teams/:id/watch?projectId=…            { enabled } 持续跟踪
 *   DELETE /api/research-teams/:id?projectId=…                删除 (files stay in the workspace)
 *   POST /api/research-teams/:id/restore?projectId=…          撤销删除
 *   POST /api/research-teams/:id/evidence-card?projectId=…    a closed 课题 as a draft evidence card in the person's own zone
 *
 * With no service (no PostgreSQL, the switch off) `available` is false and the page does not offer 发起课题.
 * @param {{ store: any, teams: import('./researchTeamService.mjs').ResearchTeams | null, zones?: import('./evidenceZoneService.mjs').EvidenceZoneService | null, maxJsonBytes?: number }} dependencies
 */
export function createResearchTeamRoutes({ store, teams, zones = null, maxJsonBytes = 64 * 1024 }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    const download = DOWNLOAD.exec(url.pathname);
    if (!download && url.pathname !== PREFIX && !url.pathname.startsWith(`${PREFIX}/`)) return false;
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const projectId = download ? decodeURIComponent(download[1]) : url.searchParams.get("projectId");
    assertClientProject(projectId);
    const project = await store.requireProject(user, projectId);
    const parts = (download ? [download[2], ...download[3].split("/")] : url.pathname.slice(PREFIX.length).split("/").filter(Boolean))
      .map((part) => decodeURIComponent(part));
    const method = req.method ?? "GET";
    if (parts.length === 0 && method === "GET") {
      // `evidenceCards`: whether a closed 课题 can become a draft card here (the evidence zones ride the frontier switch).
      sendJson(res, 200, { data: { available: Boolean(teams), evidenceCards: Boolean(teams && store.config.frontierEnabled), teams: teams ? await teams.list(project) : [] } });
      return true;
    }
    if (!teams) throw new HttpError(409, "research_team_unavailable", "Research teams are not available on this deployment.");
    if (parts.length === 0 && method === "POST") {
      const body = await readJson(req, maxJsonBytes);
      sendJson(res, 202, { data: await teams.create(project, { title: body?.title, kind: body?.kind, watch: body?.watch, requestId: body?.requestId, materials: body?.materials }) });
      return true;
    }
    const [id, action, format] = parts;
    const raw = action === "files" && format === "raw" && parts.length === 3;
    if (!ID.test(id ?? "") || (parts.length > 2 && !raw)) throw new HttpError(404, "research_team_not_found", "This research is unavailable.");
    if (!action && method === "GET") { sendJson(res, 200, { data: await teams.get(project, id) }); return true; }
    if (!action && method === "DELETE") { sendJson(res, 200, { data: await teams.remove(project, id) }); return true; }
    if (action === "file" && method === "GET") { sendJson(res, 200, { data: await teams.file(project, id, url.searchParams.get("path") ?? "") }); return true; }
    if (raw && method === "GET") {
      const { handle, stat, filename } = await teams.rawFile(project, id, url.searchParams.get("path") ?? "");
      try {
        res.writeHead(200, downloadHeaders(filename, downloadType(filename), stat.size));
        if (stat.size > 0) await pipeline(handle.createReadStream({ start: 0, end: stat.size - 1 }), res);
        else res.end();
      } finally {
        await handle.close();
      }
      return true;
    }
    if (action === "archive" && method === "GET") {
      const { filename, chunks, size } = await teams.archive(project, id);
      res.writeHead(200, downloadHeaders(filename, "application/zip", size));
      await pipeline(Readable.from(chunks), res);
      return true;
    }
    if (method === "POST") {
      if (action === "pause") { sendJson(res, 200, { data: await teams.pause(project, id) }); return true; }
      if (action === "resume") { sendJson(res, 200, { data: await teams.resume(project, id) }); return true; }
      if (action === "stop") { sendJson(res, 200, { data: await teams.stopTeam(project, id) }); return true; }
      if (action === "note") { const body = await readJson(req, maxJsonBytes); sendJson(res, 202, { data: await teams.note(project, id, body?.text, body?.context ?? null) }); return true; }
      if (action === "question") { const body = await readJson(req, maxJsonBytes); sendJson(res, 202, { data: await teams.changeQuestion(project, id, body?.text) }); return true; }
      if (action === "rename") { const body = await readJson(req, maxJsonBytes); sendJson(res, 200, { data: await teams.rename(project, id, body?.name) }); return true; }
      if (action === "restart") { sendJson(res, 202, { data: await teams.restart(project, id) }); return true; }
      if (action === "restore") { sendJson(res, 200, { data: await teams.restore(project, id) }); return true; }
      if (action === "watch") { const body = await readJson(req, maxJsonBytes); sendJson(res, 200, { data: await teams.setWatch(project, id, body?.enabled === true) }); return true; }
    }
    if (action === "evidence-card" && method === "POST") {
      if (!store.config.frontierEnabled) throw new HttpError(404, "frontier_not_enabled", "The frontier feed is not enabled.");
      const { publishResearchTeamCard } = await import("./evidenceCardFromResearchTeam.mjs");
      const body = await readJson(req, maxJsonBytes);
      const data = await publishResearchTeamCard({ project, user, id, zoneId: body?.zoneId, teams, ...(zones ? { zones } : {}) });
      sendJson(res, data.created ? 201 : 200, { data });
      return true;
    }
    throw new HttpError(404, "not_found", "Route not found.");
  };
}
