import { HttpError, readJson, sendJson } from "./security.mjs";
import { assertClientProject } from "./internalProjects.mjs";

const ID = /^rt-[a-z0-9]{8,24}$/;

/**
 * `/api/research-teams`: 「虚拟课题组」 on 主动科研.
 *
 *   GET  /api/research-teams?projectId=…                      { data: { available, teams: [summary] } }
 *   POST /api/research-teams?projectId=…                      { title, kind, watch?, requestId, materials? } → 202 { data: summary }
 *   GET  /api/research-teams/:id?projectId=…                  { data: summary + notebook (read and labelled) + roundList }
 *   GET  /api/research-teams/:id/file?projectId=…&path=…      { data: { path, text } }  a text file under research/<id>/
 *   POST /api/research-teams/:id/pause|resume|stop|restart?projectId=…
 *   POST /api/research-teams/:id/note?projectId=…             { text, context? }   the person's words to the team (context: { kind, id, label })
 *   POST /api/research-teams/:id/question?projectId=…         { text }   修改研究问题
 *   POST /api/research-teams/:id/rename?projectId=…           { name }   the name on the page; empty for the question
 *   POST /api/research-teams/:id/watch?projectId=…            { enabled } 持续跟踪
 *   DELETE /api/research-teams/:id?projectId=…                删除 (files stay in the workspace)
 *   POST /api/research-teams/:id/restore?projectId=…          撤销删除
 *
 * With no service (no PostgreSQL, the switch off) `available` is false and the page does not offer 发起课题.
 * @param {{ store: any, teams: import('./researchTeamService.mjs').ResearchTeams | null, maxJsonBytes?: number }} dependencies
 */
export function createResearchTeamRoutes({ store, teams, maxJsonBytes = 64 * 1024 }) {
  return async (/** @type {any} */ req, /** @type {any} */ res) => {
    const url = new URL(req.url ?? "/", "http://evimed.local");
    if (url.pathname !== "/api/research-teams" && !url.pathname.startsWith("/api/research-teams/")) return false;
    const { user } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
    await store.assertCsrf(req, url.pathname);
    const projectId = url.searchParams.get("projectId");
    assertClientProject(projectId);
    const project = await store.requireProject(user, projectId);
    const parts = url.pathname.slice("/api/research-teams".length).split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    const method = req.method ?? "GET";
    if (parts.length === 0 && method === "GET") {
      sendJson(res, 200, { data: { available: Boolean(teams), teams: teams ? await teams.list(project) : [] } });
      return true;
    }
    if (!teams) throw new HttpError(409, "research_team_unavailable", "Research teams are not available on this deployment.");
    if (parts.length === 0 && method === "POST") {
      const body = await readJson(req, maxJsonBytes);
      sendJson(res, 202, { data: await teams.create(project, { title: body?.title, kind: body?.kind, watch: body?.watch, requestId: body?.requestId, materials: body?.materials }) });
      return true;
    }
    const [id, action] = parts;
    if (!ID.test(id ?? "") || parts.length > 2) throw new HttpError(404, "research_team_not_found", "This research is unavailable.");
    if (!action && method === "GET") { sendJson(res, 200, { data: await teams.get(project, id) }); return true; }
    if (!action && method === "DELETE") { sendJson(res, 200, { data: await teams.remove(project, id) }); return true; }
    if (action === "file" && method === "GET") { sendJson(res, 200, { data: await teams.file(project, id, url.searchParams.get("path") ?? "") }); return true; }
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
    throw new HttpError(404, "not_found", "Route not found.");
  };
}
