import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  MCP_TOOL_BASE_NAMES,
  ROOT_VISIBLE_MCP_BASE_NAMES,
  classifyEvidenceSourceError,
  mcpToolBaseName,
  narrateToolCall,
  phaseOfToolCall,
} from "../index.mjs";

test("the ordinary conversation can call the managed evidence answer and classify every relay error", async () => {
  const name = mcpToolBaseName("mcp__evimed__evidence_answer");
  assert.equal(name, "evidence_answer");
  assert.ok(MCP_TOOL_BASE_NAMES.includes(name) && ROOT_VISIBLE_MCP_BASE_NAMES.includes(name));
  /** @param {string} file */
  const read = (file) => readFile(new URL(`../../../${file}`, import.meta.url), "utf8");
  const [gateway, client, relay] = await Promise.all([
    read("apps/server/src/publicSourceGateway.mjs"),
    read("apps/server/src/aiReactChatClient.mjs"),
    read("runtime/mcp/evimed-research/evidence_answer.py"),
  ]);
  /** @param {string} source */
  const codes = (source) => new Set([...source.matchAll(/"(ai_react_[a-z_]+)"/g)].map((match) => match[1]));
  const upstream = codes(gateway + client);
  assert.ok(upstream.has("ai_react_unconfigured") && upstream.has("ai_react_generation_partial"));
  assert.deepEqual(codes(relay), upstream);
  for (const code of [...upstream, "evidence_answer_gateway_error", "evidence_answer_unavailable", "evidence_answer_response_invalid"]) {
    const inputError = code === "ai_react_invalid_input" || code === "ai_react_question_invalid";
    assert.equal(classifyEvidenceSourceError(code), inputError ? "terminal" : "recoverable", code);
  }
});

test("full text narration identifies a single paper or counts a pair", () => {
  const tool = "mcp__evimed__open_access_full_text";
  assert.equal(narrateToolCall(tool, { identifier: "PMC1234567" }).text, "取全文：PMC1234567");
  assert.equal(narrateToolCall(tool, { identifiers: ["PMC1234567", "PMC2345678"] }).text, "取 2 篇文献的全文");
});

test("locate_quote is a research tool the children use, not the orchestrator", () => {
  assert.ok(MCP_TOOL_BASE_NAMES.includes("locate_quote"));
  assert.equal(mcpToolBaseName("mcp__evimed__locate_quote"), "locate_quote");
  // Claim work happens in the delegated child that read the source; the root
  // plans and delegates, and every schema it carries is paid on each request.
  assert.equal(ROOT_VISIBLE_MCP_BASE_NAMES.includes("locate_quote"), false);
  assert.equal(phaseOfToolCall("mcp__evimed__locate_quote"), "claims");
});

test("a quotation check narrates its verdict in the reader's language", () => {
  const found = narrateToolCall("mcp__evimed__locate_quote", { quote: "low-dose aspirin did not prolong survival" }, { data: { found: true } });
  assert.equal(found.known, true);
  assert.match(found.text, /^核对引文：「low-dose aspirin did not…」 → 原文中有$/);
  assert.match(narrateToolCall("mcp__evimed__locate_quote", { quote: "x" }, { found: false }).text, /原文中未找到$/);
  assert.equal(narrateToolCall("mcp__evimed__locate_quote", { quote: "x" }).text, "核对引文：「x」");
});

test("reading what a search found is narrated and phased as reading", () => {
  const label = { labelId: "label:国药准字J20130078", sections: ["contraindications"] };
  assert.equal(narrateToolCall("mcp__evimed__drug_label_search", label).text, "读说明书：国药准字J20130078");
  assert.equal(
    narrateToolCall("mcp__evimed__drug_label_search", label, { data: { label: { genericName: "阿司匹林肠溶片" } } }).text,
    "读说明书：阿司匹林肠溶片（国药准字J20130078）",
  );
  assert.equal(narrateToolCall("mcp__evimed__drug_label_search", { drug: "阿司匹林" }, { items: [1, 2] }).text, "查说明书：阿司匹林 → 2 条");
  assert.equal(narrateToolCall("mcp__evimed__literature_search", { pmids: ["1", "2", "3"] }).text, "读摘要：3 篇 PubMed 记录");
  assert.equal(phaseOfToolCall("mcp__evimed__drug_label_search", label), "fulltext");
  assert.equal(phaseOfToolCall("mcp__evimed__drug_label_search", { drug: "阿司匹林" }), "search");
  assert.equal(phaseOfToolCall("mcp__evimed__literature_search", { pmids: ["1"] }), "screen");
  assert.equal(phaseOfToolCall("mcp__evimed__literature_search", { query: "aspirin" }), "search");
});
