import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const webSrc = new URL("../../../web/src/", import.meta.url);

/** @param {string} specifier @param {any} context @param {any} next */
export async function resolve(specifier, context, next) {
  let target = specifier;
  if (specifier.startsWith("@/")) target = new URL(specifier.slice(2), webSrc).href;
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith(webSrc.href)) {
    target = new URL(specifier, context.parentURL).href;
  } else return next(specifier, context);
  const path = fileURLToPath(target);
  for (const candidate of [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`]) {
    if (existsSync(candidate) && !candidate.endsWith("/")) {
      try { if ((await import("node:fs")).statSync(candidate).isFile()) return next(pathToFileURL(candidate).href, context); } catch { /* next */ }
    }
  }
  return next(specifier, context);
}
