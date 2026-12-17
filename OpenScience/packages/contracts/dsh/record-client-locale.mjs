#!/usr/bin/env node
/**
 * Record the Chinese dictionaries of the pinned kernel's browser packages.
 *
 * The product rephrases some of the kernel's own strings through a private-use
 * language (`packages/harness-port/src/runtimeUiLocale.mjs`), keyed by the
 * kernel's namespaces and keys. Those keys live only in the kernel's client
 * bundles, which this repository does not install (the runtime image does), so
 * nothing noticed when the 0.1.7 upgrade drew its working indicator from a new
 * key, `message.turnProcess.deepDivingFor` — 「深度求索中，用时 N 秒」 went back on
 * every live conversation while the override of the old key, `chat.deepDiving`,
 * still passed its tests (live walk 2026-10-10). This file is what the kernel
 * says, recorded from the pinned packages, so a test can hold the override to it.
 *
 *   mkdir /tmp/dsh-client-locale && cd /tmp/dsh-client-locale
 *   for p in chat conversation subagent workspace commands trajectory input-trigger schedule model-selection; do
 *     npm pack "@deepseek-ai/dsh-client-ui-$p@<pin>" && mkdir $p && tar -xzf deepseek-ai-dsh-client-ui-$p-<pin>.tgz -C $p
 *   done
 *   node packages/contracts/dsh/record-client-locale.mjs /tmp/dsh-client-locale
 *
 * Each package's bundle declares `const zh = { … }` and registers it with
 * `ctx.locale.register(<namespace>, { zh, en })`; the namespace is a string
 * literal or a constant declared in the same bundle. A bundle with two
 * namespaces (the schedule page's `schedule.catalog` and `schedule.manager`)
 * names its dictionaries `zh$1`, `zh`, and hands one of them to `register`
 * through an object it built first (`{ zh, en, … }` bound to a constant).
 */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "acorn";
import { clientBundleOf } from "./panelRemotes.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// A representative key in every namespace. The override tests separately
// hold every product key to the recording.
const expected = {
  chat: { chat: "chat.deepDivingFor" },
  commands: { command: "description.compact" },
  conversation: { conversation: "ask.answered" },
  "input-trigger": { "slash.menu": "command" },
  "model-selection": { model: "action.reload" },
  schedule: { "schedule.catalog": "delete.action", "schedule.manager": "card.deleted" },
  subagent: { subagent: "activity.completed" },
  trajectory: { trajectory: "attachment.imageName" },
  workspace: { workspace: "actions.archive" },
};

/** Parse data only. Never import a browser bundle or evaluate expressions.
 * @param {string} source @param {Record<string,string>} required */
export function dictionariesIn(source, required) {
  const program = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  /** @param {any} node */
  const literal = node => node?.type === "Literal" && typeof node.value === "string" ? node.value
    : node?.type === "TemplateLiteral" && !node.expressions.length ? node.quasis[0].value.cooked : null;
  /** @param {any} property */
  const keyOf = property => property.type === "Property" && !property.computed
    ? property.key.name ?? literal(property.key) : null;
  const result = Object.create(null);
  /** @param {any} node @param {Map<string,any>} outer */
  function visit(node, outer) {
    if (!node || typeof node !== "object") return;
    // The published client wraps its declarations in a module factory.
    let constants = outer;
    if (node.type === "Program" || node.type === "BlockStatement") {
      const declarations = node.body.filter((/** @type {any} */ s) => s.type === "VariableDeclaration" && s.kind === "const");
      if (declarations.length) constants = new Map(outer);
      for (const statement of declarations) {
        for (const { id, init } of statement.declarations) if (id.type === "Identifier") constants.set(id.name, init);
      }
    }
    if (node.type === "CallExpression" && node.callee.property?.name === "register"
      && node.callee.object?.property?.name === "locale") {
      /** @param {any} value */
      const resolve = value => value?.type === "Identifier" ? constants.get(value.name) : value;
      const [name, holder] = node.arguments;
      const namespace = literal(resolve(name));
      const zh = resolve(holder)?.properties?.find((/** @type {any} */ p) => keyOf(p) === "zh");
      const dictionary = resolve(zh?.value);
      if (!namespace || dictionary?.type !== "ObjectExpression" || result[namespace]) throw new Error("Missing or duplicate locale registration");
      const entries = Object.create(null);
      for (const property of dictionary.properties.flatMap((/** @type {any} */ item) => {
        if (item.type !== "SpreadElement") return [item];
        const shared = resolve(item.argument);
        if (shared?.type !== "ObjectExpression") throw new Error(`Unresolved locale spread in ${namespace}`);
        return shared.properties;
      })) {
        const key = keyOf(property);
        if (!key || Object.hasOwn(entries, key)) throw new Error(`Invalid locale key in ${namespace}: ${source.slice(property.start,property.end).slice(0,80)}`);
        entries[key] = literal(resolve(property.value));
      }
      if (!Object.values(entries).some(Boolean)) throw new Error(`Empty dictionary for ${namespace}`);
      result[namespace] = Object.fromEntries(Object.entries(entries).sort(([a], [b]) => a.localeCompare(b)));
    }
    for (const child of Object.values(node)) visit(child, constants);
  }
  visit(program, new Map());
  if (!Object.keys(result).length) throw new Error("No locale dictionaries recorded");
  for (const [namespace, key] of Object.entries(required)) {
    if (!result[namespace]?.[key]) throw new Error(`Missing locale ${namespace} / ${key}`);
  }
  return result;
}

/** @param {string} root npm pack directories or a flat kernel node_modules */
export async function recordClientLocale(root) {
  const { dsh: { version: pin } } = JSON.parse(await readFile(path.resolve(here, "../../../deps-version.json"), "utf8"));
  const namespaces = Object.create(null);
  const recordedFrom = [];
  for (const [name, required] of Object.entries(expected)) {
    const pkg = `@deepseek-ai/dsh-client-ui-${name}`;
    const dir = existsSync(path.join(root, pkg))
      ? path.join(root, pkg) : path.join(root, name, "package");
    const manifest = JSON.parse(await readFile(path.join(dir, "package.json"), "utf8"));
    if (!pin || manifest.name !== pkg || manifest.version !== pin) throw new Error(`Expected ${pkg}@${pin}`);
    const found = dictionariesIn(await readFile(clientBundleOf(dir), "utf8"), required);
    for (const [key, dictionary] of Object.entries(found)) {
      if (namespaces[key]) throw new Error(`Duplicate namespace ${key}`);
      namespaces[key] = dictionary;
    }
    recordedFrom.push(`${pkg}@${pin}`);
  }
  return {
    $comment: "The pinned kernel client's Chinese dictionaries for the namespaces the product rephrases. Generated by record-client-locale.mjs; re-record on every DSH pin change.",
    pin, recordedFrom, namespaces: Object.fromEntries(Object.entries(namespaces).sort(([a], [b]) => a.localeCompare(b))),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error("usage: record-client-locale.mjs <package directory or node_modules>");
  const record = await recordClientLocale(process.argv[2]);
  await writeFile(path.join(here, "client-locale.json"), `${JSON.stringify(record, null, 1)}\n`);
  console.log(`recorded ${Object.keys(record.namespaces).length} namespaces from ${record.recordedFrom.length} packages at ${record.pin}`);
}
