// LLM-based open-domain routing (item 10b): the model reads the request and
// decides whether it commissions one of the specialist capabilities. Its answer
// is final — a specialist, or none — and no word list overrules either
// (specialistRouting.mjs has the order and the one data rule that remains).
//
// Bound sessions and structured choices (the shell's picker, a slash command)
// precede this classifier. It is fully fail-safe: any disabled flag, missing
// key, timeout, bad response, low confidence, or unknown agent id resolves to
// null (the ordinary conversation line), never an exception and never a blocked
// dispatch.
//
// It reaches the provider through `callModelForControlPlane`, metered as
// `routing`. It used to call api.deepseek.com with its own fetch, so every
// classification — one per unrouted question, on the dispatch path — was spent
// outside the usage ledger and outside the account's caps: the same second way
// out that memory extraction had until it was moved onto the gateway.
import { callModelForControlPlane } from "./modelGateway.mjs";
import { namedSpecialistIds, safetyMedicineNamed } from "./specialistRouting.mjs";

function parseClassifierJson(content) {
  if (typeof content !== "string") return null;
  const raw = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  if (!raw) return null;
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // reasoning_content is prose that happens to contain the verdict. Take the
    // last balanced object in it: the model states its answer at the end, and
    // an earlier brace may belong to something it was reasoning about.
    for (const match of [...raw.matchAll(/\{[^{}]*\}/g)].reverse()) {
      try {
        const candidate = JSON.parse(match[0]);
        if (candidate && typeof candidate === "object" && "agentId" in candidate) {
          parsed = candidate;
          break;
        }
      } catch { /* keep looking */ }
    }
    if (!parsed) return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const agentId = typeof parsed.agentId === "string" ? parsed.agentId.trim() : null;
  const confidence = Number(parsed.confidence);
  if (!agentId || !Number.isFinite(confidence)) return null;
  // "none" is an answer, not a missing one. Returning null for it made a model
  // that correctly declined indistinguishable from a model that never replied.
  return { agentId, confidence: Math.max(0, Math.min(1, confidence)) };
}

const classifierInstructions = [
  "You route one request, sent to a general-purpose research and work assistant, to at most one specialist capability from a catalog, or to none.",
  "Most requests are ordinary work the assistant does itself, and the answer is \"none\": a question, an explanation, writing, translating, editing, code, a spreadsheet or a slide deck, analysing or charting data the user holds, looking something up, a report on a technical, business or market subject, small talk. The specialists are for specific scientific or medical research deliverables, each described in the catalog.",
  "Choose only from the supplied specialists by their exact id. If none clearly fits, return agentId \"none\".",
  "Every specialist in the catalog produces a heavy deliverable (a report, analysis package, or evaluation). Route only when the user actually wants that deliverable — a plain question (mechanism, efficacy, safety, definition, how a tool works) stays \"none\" even when it mentions a drug, a disease, a method or a specialist's own subject.",
  "In particular, choose a clinical evidence synthesis agent only when the user explicitly asks for a report, systematic review, or deep evidence analysis on a medical or pharmaceutical question; a report on any other subject is not one.",
  // Topic words are the wrong signal, and they are the loudest one. Six real
  // requests for a clinical evidence review were routed away from it because
  // they mentioned what the review would have to discuss: briefs that said
  // "existing meta-analyses report..." went to the meta-analysis pipeline,
  // briefs asking whether an adverse reaction is attributable went to
  // pharmacovigilance, and a brief mentioning a dataset went to dataset
  // scoping. Each produced a deliverable nobody asked for.
  "Decide by the DELIVERABLE the request commissions, never by the topics it mentions. A request that asks you to appraise what published meta-analyses show is a literature appraisal, not a request to run a new meta-analysis. A request that asks whether a reported adverse reaction can be attributed to a drug is an evidence question, not a request for a disproportionality signal analysis. Mentioning a data source is not the same as supplying one.",
  // 2026-11-02: 「找几个meta选题不，痛风这块的找几个 肾病的找几个」 went to the conversation line, which cannot check a topic
  // against what is published and registered; five of its eight topics were already taken.
  "A request for research topics or questions to work on, however casually worded (\"find a few meta-analysis topics in gout\", 「找几个选题」, 「有什么可以做的 meta」), commissions the research-topic specialist: what the person wants is candidates checked against what is already published and registered. It is not a request to run a meta-analysis, and asking what a topic means or how to choose one is not a request for topics.",
  // W4-17 (2026-12-10): the line above makes writing ordinary work, and the manuscript-support and evidence-appraisal
  // specialists were reachable only by a person who knew their ids. The distinction is the one the deliverable makes, stated once.
  "Writing or editing is ordinary work unless it is a section of the user's own research manuscript to be written or revised from sources the user supplied or named (their analysis results, data dictionary, a set of papers, an earlier draft): \"write the discussion from these studies\", 「按这几篇文献把讨论部分写出来」, 「根据我们的结果写方法这一节」 commission the manuscript-support specialist, because every claim in the section must trace to those sources. Likewise, appraising the quality and certainty of a set of studies the user holds commissions the evidence-appraisal specialist. A request to write about a subject with no manuscript and no supplied sources, to polish wording, to translate, or to write a non-manuscript document (a report, an email, a cover letter, a slide) stays \"none\".",
  "A user who hands over a table or a file and wants it summarised, cleaned, charted, forecast or otherwise worked on is doing ordinary work: \"none\". A dataset-scoping specialist fits when the user has supplied a dataset and wants to learn which research questions or studies it can support.",
  "A message that only tells the assistant about the user — who they are, what they work on, how they want work done from now on, something to remember — asks for nothing now: \"none\".",
  "namedInRequest lists the specialist ids that appear as words in the request. A name appearing is not a request for it: the user may be translating the word, asking what it means, discussing it, or using it as an ordinary term (a code review that says peer-review, a script for a statistical analysis, a paper someone else wrote). Choose that specialist only when the user is asking for its deliverable.",
  // R-CLASS CL-53: the pharmacists' high-risk medicine list is a fact handed over, and the model reads the intent. It used to be a regex over the request's
  // wording that overruled the model's answer: a patient leaflet and a question both took a full evidence report.
  "safetyMedicineNamed is true when the request names a medicine on the pharmacists' high-risk list. For such a request, a commission of an evidence report, review, synthesis or evidence-based paper, however casually it is worded, goes to the clinical evidence synthesis agent; a patient leaflet, a lookup in a label, a dosing or safety question, or a question about a paper stays \"none\" or goes to its own specialist.",
  "Refuse any specialist whose requiredInputs the request does not actually supply. A specialist that requires a dataset must not be chosen when the user has described data rather than provided it; a specialist that requires a defined PICO must not be chosen when the request is an open appraisal question.",
  "The starterPrompts show what a request that belongs to a specialist looks like. If the request does not resemble any of them in KIND — not in vocabulary — that specialist is the wrong one.",
  "Never invent an id. Prefer \"none\" over a weak guess.",
  "Return JSON only: {\"agentId\": \"<id or none>\", \"confidence\": <0..1>}. Confidence is your calibrated probability that this specialist is the correct handler.",
].join(" ");

export class SpecialistClassifier {
  /**
   * @param {Record<string, any>} config
   * @param {{ fetchImpl?: typeof fetch, usageLedger?: any, judgeService?: any }} [options]
   */
  constructor(config, { fetchImpl = globalThis.fetch, usageLedger = null, judgeService = null } = {}) {
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.usageLedger = usageLedger;
    this.judgeService = judgeService;
    this.enabled = config?.llmRoutingEnabled === true;
    const threshold = Number(config?.llmRoutingConfidenceThreshold);
    this.threshold = Number.isFinite(threshold) ? Math.max(0, Math.min(1, threshold)) : 0.75;
    // Its own total deadline (config.mjs `llmRoutingTimeoutMs`). It borrowed
    // the model gateway's streaming idle time, clamped to 120 s, so a provider
    // that hung held a dispatch for two minutes before it fell back to the ordinary conversation.
    this.timeoutMs = Math.max(1_000, Math.min(120_000, Number(config?.llmRoutingTimeoutMs ?? 20_000) || 20_000));
  }

  get available() {
    return this.enabled && this.config?.deepseekProviderEnabled === true && Boolean(this.config?.deepseekApiKey);
  }

  /**
   * A classification that never happened, as opposed to one that concluded
   * "no specialist". Both send the turn to the answer line, but only this one
   * means the fallback is not working — and for six of six live calls it was
   * not, silently, because the token budget cut the verdict off.
   *
   * Which is why the reason now leaves this method. It used to go to stderr and
   * to `lastFailure`, a field nothing reads; the ledger recorded the same route
   * reason either way, so after a batch there was no telling which runs were
   * answered on the open-domain line because they belonged there and which were
   * sent there by a timeout. `trace` is per-call because a batch runs
   * concurrently, and a field on the shared classifier would attribute one
   * request's timeout to another's question.
   * @param {string} reason @param {{ failure?: string, verdict?: string }} [trace]
   */
  declined(reason, trace) {
    if (trace) trace.failure = reason;
    this.lastFailure = reason;
    process.stderr.write(`specialist classifier produced no verdict: ${reason}\n`);
    return null;
  }

  /**
   * @param {{ failure?: string, verdict?: string }} [trace]
   * @param {{ userId: string, projectId: string } | null} [owner] the account and
   *   project the question belongs to, which the classification is charged to
   */
  async classify(query, agents, trace, owner = null) {
    if (!this.enabled) return null;
    if (typeof query !== "string" || !query.trim()) return null;
    if (!Array.isArray(agents) || agents.length === 0) return null;
    if (this.judgeService) {
      try {
        const decision = await this.judgeService.judge("J3", {
          question: query,
          capabilities: agents.map(agent => ({ id: agent.id, title: agent.title ?? agent.id,
            description: agent.description ?? "", requiredInputs: agent.requiredInputs ?? [], starterPrompts: agent.starterPrompts ?? [] })),
        }, {
          userId: owner?.userId ?? "", projectId: owner?.projectId ?? "",
          baseline: async () => {
            const baselineTrace = {};
            const old = await this.classifyWithModel(query, agents, baselineTrace, owner);
            if (!old && baselineTrace.verdict !== "none") throw new Error("routing_baseline_unavailable");
            return { value: { agentId: old?.agentId ?? "none" } };
          },
        });
        if (decision.outcome === "escalated") return null;
        if (decision.outcome === "settled") {
          if (decision.value?.agentId === "none") {
            if (trace) trace.verdict = "none";
            return null;
          }
          const selected = agents.find(agent => agent.id === decision.value?.agentId);
          if (!selected) return null;
          return Object.freeze({ agentId: selected.id, agentVersion: selected.version,
            runtimeAgent: selected.runtimeAgent, reason: `jev:${Number(decision.confidence).toFixed(2)}`,
            confidence: decision.confidence });
        }
      } catch { /* A failed optional judge falls through to the incumbent. */ }
    }
    return this.classifyWithModel(query, agents, trace, owner);
  }

  /** The original classifier is also the independent drift comparator.
   * @param {string} query @param {any[]} agents
   * @param {{failure?:string,verdict?:string}} [trace]
   * @param {{userId:string,projectId:string}|null} [owner] */
  async classifyWithModel(query, agents, trace, owner = null) {
    if (!this.available) return null;
    const byId = new Map(agents.map((agent) => [agent.id, agent]));
    // The catalog was an id, a title, and a third of a description — enough to
    // match a topic and not enough to tell one deliverable from another. What
    // separates these agents is what they produce, what a request that belongs
    // to them looks like, and what they need supplied before they can run.
    const catalog = agents.map((agent) => ({
      id: agent.id,
      title: typeof agent.title === "string" ? agent.title : agent.id,
      produces: typeof agent.description === "string" ? agent.description : "",
      requiredInputs: Array.isArray(agent.requiredInputs) ? agent.requiredInputs : [],
      requestsThatBelongHere: Array.isArray(agent.starterPrompts) ? agent.starterPrompts.slice(0, 4) : [],
    }));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const body = await callModelForControlPlane({
        config: this.config, usageLedger: this.usageLedger, fetchImpl: this.fetchImpl,
      }, {
        userId: owner?.userId ?? "",
        projectId: owner?.projectId ?? "",
        purpose: "routing",
        signal: controller.signal,
        body: {
          model: this.config.deepseekModel,
          // Thinking off, as the kernel's own title row runs. A closed-set
          // choice is not a reasoning task, and it sits on the dispatch path,
          // where every second is the researcher waiting for the run to start.
          // With thinking on, `temperature` was ignored and the budget was a
          // race against the reasoning: at 200 tokens six of six live
          // classifications came back with empty content, and the pro tier
          // emptied 2,000 too, so it grew to 8,000. Both V4 tiers honour the
          // switch and then write no reasoning at all, so the budget holds the
          // verdict alone: about twenty tokens of JSON, with room for a fence
          // or a stray sentence around it.
          thinking: { type: "disabled" },
          temperature: 0,
          max_tokens: 512,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: classifierInstructions },
            // Keep the shared catalog in the cacheable prefix for different questions.
            { role: "user", content: JSON.stringify({
              specialists: catalog,
              query: query.slice(0, 4_000),
              namedInRequest: namedSpecialistIds(query, agents),
              safetyMedicineNamed: safetyMedicineNamed(query),
            }) },
          ],
        },
      });
      // Read the verdict wherever the model put it. With thinking off it
      // belongs in content; a model that reasons anyway may still carry the
      // JSON in reasoning_content, and a classification we already paid for
      // should not be discarded over which field it arrived in.
      const message = body?.choices?.[0]?.message;
      const parsed = parseClassifierJson(message?.content) ?? parseClassifierJson(message?.reasoning_content);
      // No verdict at all is a broken classifier; "none" and a low-confidence
      // guess are verdicts. Only the first is worth reporting, and it used to
      // be indistinguishable from the other two.
      if (!parsed) return this.declined(message?.content?.trim() ? "unparseable" : "empty_content", trace);
      // An affirmative "no specialist fits" is a decision, and the caller has to
      // be able to tell it from a classification that never happened: both go
      // to the ordinary line, but only the second means the classifier is not
      // working. Only the explicit `none` is recorded as a verdict.
      if (parsed.agentId.toLowerCase() === "none") {
        if (trace) trace.verdict = "none";
        return null;
      }
      const agent = byId.get(parsed.agentId);
      if (!agent) return null;
      if (parsed.confidence < this.threshold) return null;
      return Object.freeze({
        agentId: agent.id,
        agentVersion: agent.version,
        runtimeAgent: agent.runtimeAgent,
        reason: `llm:${parsed.confidence.toFixed(2)}`,
        confidence: parsed.confidence,
      });
    } catch (error) {
      return this.declined(error?.name === "AbortError" ? "timeout"
        : error?.code === "model_gateway_upstream_error" || error?.code === "model_gateway_payment_required" ? `http_${error.upstreamStatus ?? error.status}`
          : `error_${error?.code ?? "unknown"}`, trace);
    } finally {
      clearTimeout(timeout);
    }
  }
}
