// W4-11: milestones.csv was split on raw commas, so a quoted outcome shifted the columns and raised a false required
// finding. W4-10a / D4-4: a requirement's quote is looked up in the call document the package names, and the audit is
// asked to show the quote beside the requirement — advisory labels. Seeded generator loops; finding ids in the names.
import assert from "node:assert/strict";
import test from "node:test";

import { csvRecords } from "../src/csvRecords.mjs";
import { runGate } from "../src/contractRegistry.mjs";

/** @param {number} seed */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const CASES = 300;
const PIECES = ["plain", "a,b", "say \"hi\"", "line1\nline2", "中文, 逗号", "", " spaced ", "\"\"", "x\r\ny", "完成基线, 入组 300 例"];
/** @param {string} field */
const encode = (field) => (/[",\r\n]/.test(field) || field !== field.trim() ? `"${field.replace(/"/g, '""')}"` : field);

test("W4-11 property: csvRecords inverts any quoted-field encoding — commas, quotes and line breaks inside fields", () => {
  const next = prng(411);
  for (let index = 0; index < CASES; index += 1) {
    const width = 1 + Math.floor(next() * 5);
    /** @type {string[][]} */
    const records = Array.from({ length: 1 + Math.floor(next() * 5) }, () =>
      Array.from({ length: width }, () => PIECES[Math.floor(next() * PIECES.length)] + (next() < 0.3 ? PIECES[Math.floor(next() * PIECES.length)] : "")));
    // A record whose only field is empty is a blank line to every reader: keep one real value in each.
    for (let at = 0; at < records.length; at += 1) if (records[at].every((field) => field === "")) records[at] = ["v", ...records[at].slice(1)];
    const eol = next() < 0.5 ? "\n" : "\r\n";
    const encoded = records.map((record) => record.map(encode).join(",")).join(eol) + (next() < 0.5 ? eol : "");
    assert.deepEqual(csvRecords(encoded), records, `case ${index}: ${JSON.stringify(encoded)}`);
  }
});

test("W4-11: blank lines are no record, a BOM is dropped, an open quote runs to the end", () => {
  assert.deepEqual(csvRecords("﻿a,b\n\n\nc,d\n"), [["a", "b"], ["c", "d"]]);
  assert.deepEqual(csvRecords('a,"b\nc'), [["a", "b\nc"]]);
  assert.deepEqual(csvRecords(""), []);
  assert.deepEqual(csvRecords("a,\n"), [["a", ""]]);
});

const input = (/** @type {Record<string, string>} */ files, /** @type {Record<string, any>} */ extra = {}) => ({
  contractKind: "grant-proposal-package", files: new Map(Object.entries(files)), expectedOutputs: [], ...extra,
});
const required = (/** @type {{ issues: { severity?: string, code: string, path?: string }[] }} */ verdict, path = "milestones.csv") =>
  verdict.issues.filter((entry) => entry.severity === "required" && entry.path === path);

test("W4-11 original case: a quoted outcome with a comma before the date column is not read as a missing date", () => {
  const verdict = runGate(input({ "milestones.csv": 'milestone,outcome,date,owner\nM1,"完成基线, 入组",2027-06,PI\nM2,"访谈, 随访",2027-12,PI\n' }));
  assert.deepEqual(required(verdict), []);
  assert.equal(verdict.metrics.grantMilestones, 2);
});

test("W4-11 property: milestones with any quoted field text never raise 'no date' while every row has a date, and always do when one is blank", () => {
  const next = prng(4110);
  for (let index = 0; index < CASES; index += 1) {
    const rows = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, k) => [`M${k + 1}`, PIECES[Math.floor(next() * PIECES.length)] || "o", `2027-0${1 + k}`, "PI"]);
    const columns = ["milestone", "outcome", "date", "owner"];
    const withBlank = rows.map((row) => [...row]);
    const blankAt = Math.floor(next() * rows.length);
    withBlank[blankAt][2] = "";
    const toText = (/** @type {string[][]} */ table) => [columns, ...table].map((row) => row.map(encode).join(",")).join("\n");
    assert.deepEqual(required(runGate(input({ "milestones.csv": toText(rows) }))), [], `case ${index}`);
    const undated = required(runGate(input({ "milestones.csv": toText(withBlank) })));
    assert.equal(undated.length, 1, `case ${index}`);
    assert.match(/** @type {any} */ (undated[0]).message, /1 milestone\(s\) have no date/);
  }
});

const CALL = "第三条 本指南所称面上项目资助期限为四年。\n第七条 申请书应当全面实行无纸化申请，不再提交纸质材料。";
const requirements = (/** @type {Record<string, any>[]} */ entries, callDocumentPath = "call.txt") => JSON.stringify({ callDocumentPath, requirements: entries });

test("W4-10a original case: a requirement whose quote is not in the named call document is labelled, advisory only", () => {
  const verdict = runGate(input({
    "call.txt": CALL,
    "call-requirements.json": requirements([
      { id: "R-01", requires: "资助期限四年", sourceQuote: "面上项目资助期限为四年" },
      { id: "R-11", requires: "获批后补交纸质签字盖章页", sourceQuote: "获批后须补交纸质签字盖章页" },
    ]),
    "grant-audit.md": "R-01 面上项目资助期限为四年 已覆盖\nR-11 获批后须补交纸质签字盖章页 已覆盖",
  }));
  const found = verdict.issues.filter((entry) => entry.code === "grant_requirement_quote_not_in_call");
  assert.equal(found.length, 1);
  assert.match(found[0].message, /R-11/);
  assert.doesNotMatch(found[0].message, /R-01/);
  assert.equal(found[0].severity, "advisory");
});

test("W4-10a property: a quote cut from the call is never flagged; a quote that is not in it always is; with no call file nothing is judged", () => {
  const next = prng(410);
  const call = Array.from({ length: 40 }, (_, k) => `第${k + 1}条 申请人应当在${2026 + k}年提交材料并说明经费预算 ${k}。`).join("\n");
  const lines = call.split("\n");
  for (let index = 0; index < CASES; index += 1) {
    const real = lines[Math.floor(next() * lines.length)];
    // Cut on word boundaries: a quotation that cuts a number in half is refused by the locator on purpose.
    const words = real.split(" ");
    const first = Math.floor(next() * words.length);
    const cut = words.slice(first, first + 1 + Math.floor(next() * (words.length - first))).join(" ");
    const invented = `须补交纸质签字盖章页 ${index} 次`;
    const flagged = (/** @type {string} */ quote, /** @type {boolean} */ withCall = true) => runGate(input({
      ...(withCall ? { "call.txt": call } : {}),
      "call-requirements.json": requirements([{ id: "R-1", requires: "r", sourceQuote: quote }]),
    })).issues.some((entry) => entry.code === "grant_requirement_quote_not_in_call");
    assert.equal(flagged(cut), false, `case ${index}: ${cut}`);
    assert.equal(flagged(invented), true, `case ${index}`);
    assert.equal(flagged(invented, false), false, "no call document among the files: not judged");
  }
});

test("D4-4: a requirement audited without its quote beside it is named once, aggregated; with the quote shown it is not", () => {
  const entries = [
    { id: "R-03", requires: "起始时间 2027年1月1日", sourceQuote: "面上项目资助期限为四年" },
    { id: "R-11", requires: "无纸化", sourceQuote: "全面实行无纸化申请" },
  ];
  const named = (/** @type {string} */ audit) => runGate(input({ "call-requirements.json": requirements(entries, ""), "grant-audit.md": audit })).issues
    .filter((entry) => entry.code === "grant_audit_quote_not_shown");
  const bare = named("R-03 已覆盖\nR-11 已覆盖");
  assert.equal(bare.length, 1);
  assert.match(bare[0].message, /R-03, R-11/);
  assert.equal(bare[0].severity, "advisory");
  assert.deepEqual(named("R-03 已覆盖 引文：面上项目资助期限为四年\nR-11 已覆盖 引文：全面实行无纸化申请"), []);
});
