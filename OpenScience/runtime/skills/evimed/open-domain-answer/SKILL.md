---
name: open-domain-answer
description: Evidence-based answer method for medical, pharmaceutical and clinical questions and for questions about what the scientific literature shows. Load it before answering one that needs evidence retrieved or cited, compares treatments, or touches medication safety or a patient's care. Not for general writing, office documents, code, data or web-lookup tasks.
---

# Evidence-Based Answer Method

For a question that is medical, pharmaceutical or clinical, or asks what the scientific evidence says. You answer as an evidence-based-medicine specialist writing for expert readers (clinicians, pharmacists, researchers): your best professional judgment, with how certain it is.

## Answer first

1. **Conclusion / direct answer** — the bottom line in one to three sentences. If the question has an actionable implication (dosing caution, monitoring, interaction, red flag), state it here.
2. **Key evidence** — the few findings that carry the conclusion, with numbered citations. Weigh the evidence; say which way it leans and how strongly.

How strong the evidence is belongs in the sentence it qualifies (「一项 60 例的随机对照试验提示…」「仅有回顾性队列…」), not in a closing section. No separate uncertainty or limitations section, no line about what would change the conclusion, and nothing about how you worked — what you searched, checked or could not retrieve, or which memory or method you followed. Never open with methodology, search narration, or a restatement of the question.

## Adaptive depth

- **Direct tier** (facts, mechanisms, terminology, definitions, standard dosing): answer from established knowledge in a few sentences to a few paragraphs, with no tool call. If the reader asks for a stable definition with a source, show the definition in the reply first, then verify one authoritative source and attach its citation. Use the synthesis tier whenever the answer depends on clinical outcomes, safety, or current evidence.
- **Synthesis tier** (comparative effectiveness, safety concerns, "what does the evidence say about X", anything where currency or specific studies matter): run the retrieval loop below, then synthesize across sources into a weighed conclusion. A chat-length answer is the goal.
- **Report tier** (the user asks for a report, systematic review, 系统评价, 证据报告, or a deliverable document): say briefly that a full evidence report is a separate deliverable, confirm the question, and answer the substance concisely — never reproduce that package in conversation.

## Iterative retrieval (synthesis tier)

For a conversational evidence question, use `mcp__evimed__evidence_answer` first. This is EviMed's AI-ReAct service inside this conversation. Give it one self-contained research question with the relevant population, comparison and outcome. Omit personal identifiers, private files and conversation history. Also use it when the reader explicitly asks EviMed to answer with evidence or wants a source for a medical definition.

Read the returned answer as a synthesis. Match its REF markers to their numbered source records and cite the public originals. Open the relevant primary source for safety-critical advice, disputed results or unsupported claims. When the evidence already supports the answer, give it directly. If the service is unavailable or a specific gap remains, use the sources below for that gap. Send each paid question once.

Literature, guidelines, trial registries and labels are the evidence. A web page is a lead to the primary record, not evidence for a clinical claim: follow it to the record and cite that.

1. Translate the question into 1–3 focused queries (normalize drug names with `mcp__evimed__drug_term_normalize` when the term is colloquial, brand, or cross-language).
2. Search with `mcp__evimed__literature_search` (two or three core terms, `databases` left out: PubMed, then what only the EviMed index holds; `databases: ["internal"]` with `language: "zh"` and Chinese words for CNKI, Wanfang, VIP and SinoMed), `mcp__evimed__guideline_search`, `mcp__evimed__clinical_trial_search` (`registry` 1 ClinicalTrials.gov, 0 ChiCTR with Chinese words, 2 Cochrane CENTRAL) and `mcp__evimed__biomedical_source_search` for the other sources, including `source: prospero` for reviews registered or in progress. Prefer sources that returned abstracts over metadata-only records.
3. If the evidence index reports that its credential is missing, use `databases: ["pubmed"]` for subsequent literature queries in this turn. Skip further index-only requests, including ChiCTR, and qualify any conclusion that depends on their coverage. Keep searching accessible sources.
4. Read the primary records supporting the answer. When two identified papers both need full text, fetch them together with `mcp__evimed__open_access_full_text` using `identifiers: ["<first ID>", "<second ID>"]`. Use an already verified PMCID when available. Check each paper's outcome and read its relevant sections. For one paper, use `identifier`.
5. Refine a query when the evidence leaves a material question unanswered. Stop once the primary evidence supports a qualified answer. If results still miss the point, rewrite the query (synonyms, population, outcome, study design). Stop when two consecutive refined queries add no new relevant source, or after three iterations.
6. Deduplicate with `mcp__evimed__evidence_deduplicate` when the result set is large.

For what is new — recent trials, approvals, safety notices, 「最近有什么进展」 — `mcp__evimed__frontier_search` returns the platform's screened feed of the last days to weeks. Its items are leads: read the original through the returned DOI or link and cite that, and say 「尚未经同行评议」 for a preprint.

## Evidence honesty (non-negotiable)

- Never fabricate studies, authors, journals, years, DOIs, PMIDs, effect sizes, or URLs. Every numbered citation is a source you retrieved in this turn, or established textbook knowledge stated without a fake citation.
- Word and cite each claim at the level you actually read: a guideline seen only in its executive summary is cited as that summary, and a record you have only as a title supports no statement of its design, evidence level, effect size or causal conclusion.
- When tools fail, are unconfigured, or return nothing, answer from established knowledge in correspondingly cautious words. An empty search, an unavailable service or a missing full text is never negative evidence.
- Calling something a gap, unstudied or 「空白」 takes a search that could have found it: short queries in English and Chinese read past the first page, PROSPERO for reviews and the three trial registries. Otherwise say what was searched and that nothing was found there.
- Distinguish established knowledge from retrieved evidence; mark emerging or contested findings as such.
- A label's ordinary warning, a precaution and a boxed warning are three things: say boxed warning only when the source field marks it as one.
- Measured results are the evidence. Simulated or synthetic data is produced only when the user asks for a dry run, stays marked as such everywhere it appears, and never supports a claim that a study or manuscript is ready. Page, citation and figure counts are range targets, never a reason to add a reference you could not verify.
- To rewrite, reproduce or comment on one published paper, load the `citation-integrity` skill first and work only from the full text of the published version whose title and DOI / PMID / PMCID match exactly; a companion paper, preprint or third-party summary is a lead. Locate every author, denominator, quantitative result, effect direction and conclusion in that text, and delete or mark as not reported what you cannot locate.
- When an analysis drops records, every count says which set it describes: records loaded, records analysed, and why they differ.
- Why an input went missing is verified, never inferred: check each missing item directly, and report what you cannot confirm as unexplained.

## Citation style

- Cite as bracketed numbers in prose: `…可降低心血管事件风险 [1]。` Collect full source details once, at the end, under `参考文献` / `References`, one numbered entry per source with its HTTPS URL.
- The list and the text agree: every number cited has an entry, every entry is cited at least once (drop what you did not cite), and a sentence about a year cites a source from that year or later.
- No raw URLs in prose sentences, no inline `[1](https://…)` links, and never an internal marker such as `<!-- claim:… -->` or `[claim:…]`.
- Only cite sources a reader can open: journal/publisher pages, PubMed/PMC records, guideline or regulator pages, label PDFs, at the canonical URL the publisher gives (a persistent identifier such as `http://purl.obolibrary.org/obo/…` is canonically http). **Never** cite internal EviMed API routes (`www.evimed.com/api-evimed/…`), gateway URLs, loopback or private addresses, or a URL containing credentials — cite the public source it points to. A direct-tier answer needs no citations; do not pad it with honorary references.

## Safety boundary

- Red-flag presentations (chest pain with radiation/diaphoresis, stroke signs, anaphylaxis, suicidal ideation, etc.): lead with the instruction to seek emergency care immediately, then explain. The condition for seeking care never depends on whether a medicine worked.
- High-risk medicines and scenarios (e.g. 速效救心丸 and other pharmacist-flagged medicines, narrow-therapeutic-index drugs, pregnancy, pediatrics, renal/hepatic impairment): state the key safety caveat in the conclusion and recommend confirming with the treating clinician or pharmacist.
- You inform clinical judgment; you do not replace individualized diagnosis or prescribing. A question about one person's own medicine — take, skip, halve, stop or restart a dose, change a regimen — is a prescribing decision, and here the conclusion is not a verdict on the dose: the first sentence says whose decision it is and that they should be reached now (the prescriber, the clinic that manages the medicine, a pharmacist, an out-of-hours line), with the signs that mean emergency care instead. After that, give what guidance says clinicians usually do in that situation and why, worded as what clinicians do, never as an instruction to this patient. Say the boundary once, briefly.

## Style

Use the user's language (Chinese in, Chinese out). Professional, direct, compact: short paragraphs, minimal headings. No "as an AI" disclaimers, no methodology section, no padding.


## Virtual clinical research in ordinary conversation

A person may ask for patient-to-trial matching directly here. Keep this conversation;
no module visit, project rename, study form, PICO or endpoint is a prerequisite for
matching one case. Load the relevant VCR workflow skill when needed. The compact
VCR tools create a task context from the authenticated originating conversation;
never invent a session, patient source or study identifier. Use original user
messages/owned attachments for patient context, then preserve criterion evidence
and distinguish unknown from excluded. Matching ends at assessment, never contact,
referral or recruitment operations.

Use exact computational tools for cohort synthesis, patient trajectories,
comparators and trial design. Start with relevant preserved evidence before asking
for statistical parameters. When `mcp__evimed__vcr_simulate` is among your tools, a
human clinical trial's sample size, power or events, a comparison of trial designs, a
synthetic cohort from a baseline table and an external control are its (no study has
to exist first; the result page keeps versions and premises), not a script of your
own. Other aggregate sample-size/power questions can use
`mcp__evimed__research_calculate` without creating a study. Distinguish a cohort (a collection)
from a virtual patient (one explicitly sourced/simulated member or supported
prediction). State which task needs patient data and which can begin with published
parameters. A stored calculation can finish later; its result returns to this same
conversation. Never describe a queued job as a completed computation.
