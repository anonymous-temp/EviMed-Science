import assert from "node:assert/strict";
import { test } from "node:test";

import { lookupProductGuidelines } from "../src/evidenceZoneGuidelineLookup.mjs";

const diabetes = {
  product: "达格列净", indication: "2型糖尿病",
  productTerms: ["Dapagliflozin"], indicationTerms: ["Diabetes Mellitus, Type 2"],
};
const her2 = {
  product: "德曲妥珠单抗", indication: "HER2阳性转移性乳腺癌",
  productTerms: ["Trastuzumab Deruxtecan"], indicationTerms: ["HER2-Positive Metastatic Breast Cancer"],
};

/** @param {string} uid @param {string} title @param {string[]} [pubtype] */
function summary(uid, title, pubtype = ["Practice Guideline"]) {
  return { uid, title, pubtype, fulljournalname: "Journal of Clinical Oncology", pubdate: "2026 Mar", epubdate: "2026 Feb 3" };
}

test("PubMed guideline lookups distinguish drug and disease references and reject misleading or duplicate metadata", async () => {
  const [productId, excludedSubtypeId, conditionId, duplicateId, retractedId] = ["35640077", "41999684", "42041719", "42041800", "99999999"];
  /** @type {string[]} */
  const called = [];
  const result = await lookupProductGuidelines(her2, {
    fetchImpl: async (input, options) => {
      const url = new URL(String(input));
      called.push(url.pathname);
      assert.equal(url.origin, "https://eutils.ncbi.nlm.nih.gov");
      assert.equal(options?.redirect, "error");
      assert.equal(url.searchParams.has("api_key"), false);
      if (url.pathname.endsWith("/esearch.fcgi")) {
        const term = url.searchParams.get("term") ?? "";
        assert.match(term, /"HER2 positive"\[tiab\]/);
        assert.match(term, /"Practice Guideline"\[pt\]/);
        assert.doesNotMatch(term, /HER2阳性转移性乳腺癌|德曲妥珠单抗/);
        const productQuery = term.includes('"trastuzumab deruxtecan"[tiab]');
        return Response.json({ esearchresult: { idlist: productQuery ? [productId, excludedSubtypeId] : [productId, conditionId, duplicateId, retractedId] } });
      }
      assert.equal(url.searchParams.get("id"), [productId, excludedSubtypeId, conditionId, duplicateId, retractedId].join(","));
      return Response.json({ result: {
        uids: [productId, excludedSubtypeId, conditionId, duplicateId, retractedId],
        [productId]: summary(productId, "Systemic Therapy for Advanced HER2-Positive Breast Cancer: ASCO Guideline Update."),
        [excludedSubtypeId]: summary(excludedSubtypeId, "Expert Consensus for Metastatic HER2-Negative Breast Cancer."),
        [conditionId]: summary(conditionId, "National Consensus Recommendations for HER2+ Breast Cancer in Early and Metastatic Settings."),
        [duplicateId]: summary(duplicateId, "National consensus recommendations for HER2+ breast cancer in early and metastatic settings."),
        [retractedId]: summary(retractedId, "Retracted consensus on metastatic HER2-positive breast cancer", ["Retracted Publication"]),
      } });
    },
  });
  assert.equal(result.status, "available");
  assert.deepEqual(result.facts.map(({ id, referenceScope }) => [id, referenceScope]), [
    [`pubmed-guideline:${productId}`, "product"], [`pubmed-guideline:${conditionId}`, "indication"],
  ]);
  assert.deepEqual(called.map((path) => path.split("/").at(-1)), ["esearch.fcgi", "esearch.fcgi", "esummary.fcgi"]);
  for (const fact of result.facts) {
    assert.equal(fact.quote, null);
    assert.equal(fact.articleId, null);
    assert.equal(fact.recommendationScope, undefined);
    assert.equal(fact.date, "2026-02-03");
    assert.match(fact.url ?? "", /^https:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/\d+\/$/);
  }
});

test("a rate-limited drug search can still show disease references as partial coverage", async () => {
  const result = await lookupProductGuidelines(diabetes, {
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/esearch.fcgi")) {
        const term = url.searchParams.get("term") ?? "";
        assert.match(term, /"type 2 diabetes"\[ti\]/);
        if (term.includes('"dapagliflozin"[tiab]')) return new Response("", { status: 429 });
        return Response.json({ esearchresult: { idlist: ["42825923"] } });
      }
      return Response.json({ result: {
        uids: ["42825923"],
        "42825923": summary("42825923", "Management of type 2 diabetes, 2026. A consensus report by the ADA and the EASD.", ["Journal Article"]),
      } });
    },
  });
  assert.equal(result.status, "unavailable");
  assert.equal(result.facts.length, 1);
  assert.equal(result.facts[0].referenceScope, "indication");
});

test("untranslated qualified indications do not make an acronym-only PubMed request", async () => {
  const result = await lookupProductGuidelines({ ...her2, indicationTerms: [] }, {
    fetchImpl: async () => assert.fail("an untranslated indication cannot be queried as HER2 alone"),
  });
  assert.deepEqual(result, { status: "unsupported", facts: [] });
});
