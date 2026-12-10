#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

/** Validate the configured origin before sending an account credential.
 * @param {string} value */
export function foundationOrigin(value) {
  const url = new URL(value);
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash
    || (url.pathname !== "/" && url.pathname !== "")) throw new Error("foundation_origin_invalid");
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("foundation_https_required");
  }
  return url.origin;
}

/** Exercise the session, login management, project, allowance and knowledge APIs without
 * starting a runtime, creating a project, or contacting a payment provider.
 * The report contains no cookies, CSRF tokens, identity, amounts or passages.
 * This is API evidence only, never real-model or commerce acceptance.
 * @param {{baseUrl:string,username?:string,password?:string,cookie?:string,csrfToken?:string,
 * projectId?:string,query?:string,requireSearch?:boolean,fetchImpl?:typeof fetch}} options */
export async function checkPlatformFoundation({ baseUrl, username, password, cookie, csrfToken, projectId,
  query = "knowledge", requireSearch = true, fetchImpl = globalThis.fetch }) {
  const origin = foundationOrigin(baseUrl);
  const checks = [];
  let phase = "authentication";
  /** @param {string} route @param {RequestInit} [init] */
  const request = (route, init = {}) => fetchImpl(`${origin}${route}`, {
    ...init, redirect: "error", signal: AbortSignal.timeout(30_000),
  });
  const report = () => ({ ok: checks.every(check => check.status === "passed" || check.status === "skipped"),
    assessment: "control_plane_api_only", realModelVerified: false, automaticBillingVerified: false, checks });
  try {
    if (!cookie) {
      if (!username || !password) throw new Error("authentication_missing");
      const login = await request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ username, password }) });
      if (!login.ok) throw new Error("authentication_failed");
      const auth = await login.json();
      cookie = login.headers.get("set-cookie")?.split(";")[0];
      csrfToken = auth.data?.csrfToken;
      if (!cookie || !csrfToken) throw new Error("authentication_failed");
    }
    const headers = { cookie, ...(projectId ? { "x-open-science-project": projectId } : {}) };
    const me = await request("/api/me", { headers });
    if (!me.ok) throw new Error("authentication_failed");
    const identity = (await me.json()).data;
    if (!identity?.user?.id || !identity?.project?.id || !identity?.csrfToken) throw new Error("authentication_failed");
    csrfToken = identity.csrfToken;
    checks.push({ name: phase, status: "passed" });
    phase = "login_sessions";
    const sessions = await request("/api/account/sessions?limit=1", { headers });
    if (!sessions.ok) throw new Error("login_sessions_failed");
    const logins = (await sessions.json()).data;
    if (!logins || !Array.isArray(logins.items) || logins.items.length !== 1
      || !/^login_[a-f0-9]{64}$/.test(logins.items[0].id)
      || typeof logins.items[0].current !== "boolean") throw new Error("login_sessions_failed");
    checks.push({ name: phase, status: "passed" });
    phase = "projects";
    const projects = await request("/api/projects", { headers });
    if (!projects.ok) throw new Error("projects_failed");
    const owned = (await projects.json()).data;
    if (!Array.isArray(owned) || !owned.some(project => project.id === identity.project.id)
      || (projectId && identity.project.id !== projectId)) throw new Error("projects_failed");
    checks.push({ name: phase, status: "passed" });
    phase = "allowance";
    const allowance = await request("/api/account/allowance", { headers });
    if (!allowance.ok) throw new Error("allowance_failed");
    const balance = (await allowance.json()).data;
    if (!balance || typeof balance.enabled !== "boolean" || typeof balance.simulated !== "boolean") throw new Error("allowance_failed");
    checks.push({ name: phase, status: "passed", billingStatus: balance.status, simulated: balance.simulated,
      membership: balance.membership == null ? "not_provided" : "provided" });
    phase = "knowledge_search";
    if (!requireSearch) {
      checks.push({ name: phase, status: "skipped", code: "search_not_requested" });
      return report();
    }
    const search = await request("/api/kb/search", { method: "POST", headers: {
      ...headers, "content-type": "application/json", "x-open-science-csrf": csrfToken },
    body: JSON.stringify({ query, limit: 1 }) });
    if (!search.ok) throw new Error("search_failed");
    const data = (await search.json()).data;
    if (!data || data.projectId !== identity.project.id || !Array.isArray(data.hits)
      || !["empty", "indexing", "keyword", "hybrid"].includes(data.mode)) throw new Error("search_failed");
    checks.push({ name: phase, status: "passed", mode: data.mode, hits: data.hits.length });
    return report();
  } catch {
    checks.push({ name: phase, status: "failed", code: `foundation_${phase}_failed` });
    return report();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    if (args.includes("--help")) {
      console.log("Usage: node scripts/ops/platform-foundation-smoke.mjs [--without-search]\nSet OPEN_SCIENCE_FOUNDATION_BASE_URL and either SESSION_COOKIE or USERNAME + PASSWORD_FILE (same prefix). Use a dedicated test account. PROJECT_ID and QUERY are optional. Never proves real model, membership or payment readiness.");
    } else {
      if (args.some(arg => arg !== "--without-search") || args.length > 1) throw new Error("arguments_invalid");
      const env = process.env;
      const password = env.OPEN_SCIENCE_FOUNDATION_PASSWORD_FILE
        ? (await readFile(env.OPEN_SCIENCE_FOUNDATION_PASSWORD_FILE, "utf8")).replace(/\r?\n$/, "") : undefined;
      const result = await checkPlatformFoundation({ baseUrl: env.OPEN_SCIENCE_FOUNDATION_BASE_URL ?? "",
        username: env.OPEN_SCIENCE_FOUNDATION_USERNAME, password,
        cookie: env.OPEN_SCIENCE_FOUNDATION_SESSION_COOKIE, csrfToken: env.OPEN_SCIENCE_FOUNDATION_CSRF,
        projectId: env.OPEN_SCIENCE_FOUNDATION_PROJECT_ID, query: env.OPEN_SCIENCE_FOUNDATION_QUERY,
        requireSearch: !args.includes("--without-search") });
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.ok ? 0 : 1;
    }
  } catch {
    console.error(JSON.stringify({ ok: false, code: "foundation_check_configuration_invalid" }));
    process.exitCode = 2;
  }
}
