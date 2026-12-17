import assert from "node:assert/strict";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { HttpError } from "../src/security.mjs";
import { createToolUniverseGateway, TOOL_UNIVERSE_GATEWAY_PATH } from "../src/toolUniverseGateway.mjs";

async function fixture(t, options = {}) {
  const calls = [];
  let active = true;
  const project = { userId: "owner", id: options.projectId ?? "project" };
  const runtimeManager = { async assertActiveEviMedWorkloadToken(token) {
    if (!active || token !== "workload") throw new HttpError(401, "evimed_workload_token_invalid", "Invalid workload");
    return { userId: project.userId, projectId: project.id };
  } };
  const store = { userById: async (id) => ({ id }), requireProject: async (user, id) => { assert.equal(user.id, project.userId); assert.equal(id, project.id); return project; } };
  const upstream = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    calls.push({ body, authorization: req.headers.authorization, session: req.headers["mcp-session-id"], method: req.method });
    if (options.redirect) { res.writeHead(302, { location: "http://untrusted.invalid/" }); res.end(); return; }
    if (req.method === "DELETE" || body.method === "notifications/initialized") { res.writeHead(202); res.end(); return; }
    const info = { name: "EuropePMC_search_articles", type: "EuropePMCTool", description: "Search and enrich", parameter: { properties: { query: { type: "string" }, enrich_missing_abstract: { type: "boolean" }, fulltext_terms: { type: "array" } }, required: ["query"], additionalProperties: true }, test_examples: [{ query: "test", enrich_missing_abstract: true }] };
    const result = options.info && body.method === "tools/call" ? { content: [{ type: "text", text: JSON.stringify(info) }], structuredContent: info }
      : body.method === "initialize" ? { protocolVersion: "2024-11-05" }
      : body.method === "tools/list" ? { tools: ["list_tools", "grep_tools", "get_tool_info", "execute_tool"].map(name => ({ name, inputSchema: { type: "object", properties: { search_mode: { enum: ["text", "regex"] }, pattern: { type: "string" } } } })) }
      : { content: [{ type: "text", text: "public evidence" }] };
    if (options.revoke && body.method === "tools/call") active = false;
    res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "test-session" });
    res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: body.id, result })}\n\n`);
  });
  await new Promise(resolve => upstream.listen(0, "127.0.0.1", resolve));
  const handler = createToolUniverseGateway({ config: { toolUniverseMcpUrl: `http://127.0.0.1:${upstream.address().port}/mcp`, toolUniverseApiToken: "s".repeat(64) }, runtimeManager, store });
  const server = createServer((req, res) => { void handler(req, res); });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { for (const service of [server, upstream]) { service.closeAllConnections(); await new Promise(resolve => service.close(resolve)); } });
  const request = (body, token = "workload") => fetch(`http://127.0.0.1:${server.address().port}${TOOL_UNIVERSE_GATEWAY_PATH}`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { request, calls };
}

test("only active workloads reach the fixed sidecar with its private credential", async t => {
  const f = await fixture(t);
  assert.equal((await f.request({ method: "tools/list" }, "wrong")).status, 401);
  assert.equal(f.calls.length, 0);
  const response = await f.request({ method: "tools/call", params: { name: "list_tools", arguments: {} } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).result.content[0].text, "public evidence");
  assert.ok(f.calls.every(call => call.authorization === `Bearer ${"s".repeat(64)}`));
  assert.equal(f.calls.at(-1).method, "DELETE", "one caller never leaves a session for another");
});

test("caller routing fields and undeclared or recursive execution targets are refused before egress", async t => {
  const f = await fixture(t);
  for (const body of [{ method: "tools/list", projectId: "other" }, { method: "tools/list", url: "http://evil" },
    { method: "tools/call", params: { name: "execute_tool", arguments: { tool_name: "execute_tool" } } },
    { method: "tools/call", params: { name: "execute_tool", arguments: { tool_name: "python_exec" } } },
    { method: "resources/read", params: { uri: "file:///etc/passwd" } }]) {
    assert.equal((await f.request(body)).status, 400);
  }
  assert.equal(f.calls.length, 0);
});

test("redirects never receive a service credential and retired workloads receive no tool result", async t => {
  const redirected = await fixture(t, { redirect: true });
  assert.equal((await redirected.request({ method: "tools/list" })).status, 502);
  assert.equal(redirected.calls.length, 1);
  const revoked = await fixture(t, { revoke: true });
  assert.equal((await revoked.request({ method: "tools/call", params: { name: "list_tools" } })).status, 401);
});

test("URL-bearing fulltext tools and hidden URL parameters cannot bypass the public-source gateway", async t => {
  const f = await fixture(t);
  for (const tool_name of ["EuropePMC_get_fulltext", "EuropePMC_get_fulltext_snippets", "EuropePMC_get_full_text"]) {
    assert.equal((await f.request({ method: "tools/call", params: { name: "execute_tool", arguments: {
      tool_name, arguments: { fulltext_xml_url: "http://169.254.169.254/latest/meta-data/", output_format: "raw" } } } })).status, 400);
  }
  for (const arguments_ of [{ query: "test", fulltext_xml_url: "http://open-science-web:8787/internal/" },
    JSON.stringify({ query: "test", fulltext_xml_url: "http://127.0.0.1/" }),
    { query: "test", enrich_missing_abstract: true }, { query: "test", extract_terms_from_fulltext: ["dose"] },
    { query: "test", fulltext_terms: ["dose"] }]) {
    assert.equal((await f.request({ method: "tools/call", params: { name: "execute_tool", arguments: {
      tool_name: "EuropePMC_search_articles", arguments: arguments_ } } })).status, 400);
  }
  for (const [tool_name, arguments_] of [["EuropePMC_get_citations", { source: "../", article_id: "../../private" }],
    ["ClinicalTrials_get_study", { nct_id: "../../admin" }], ["PubMed_get_article", { pmid: "http://127.0.0.1/" }]]) {
    assert.equal((await f.request({ method: "tools/call", params: { name: "execute_tool", arguments: { tool_name, arguments: arguments_ } } })).status, 400);
  }
  assert.equal(f.calls.length, 0);
});

test("the actual application routes the bridge through workload authentication", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { createWebApiApp } = await import("../src/server.mjs");
  const dataDir = await mkdtemp(join(tmpdir(), "evimed-tooluniverse-app-"));
  const app = createWebApiApp({ dataDir, port: 0, runtimeMode: "mock", devAuth: false, authMode: "local", bootstrapUser: "", bootstrapPassword: "" });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const address = await app.listen(0, "127.0.0.1");
  const response = await fetch(`http://127.0.0.1:${address.port}${TOOL_UNIVERSE_GATEWAY_PATH}`, {
    method: "POST", headers: { authorization: "Bearer invalid", "content-type": "application/json" }, body: JSON.stringify({ method: "tools/list" }) });
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "evimed_workload_token_invalid");
});

function execute(tool_name, arguments_) {
  return { method: "tools/call", params: { name: "execute_tool", arguments: { tool_name, arguments: arguments_ } } };
}

test("public research lookups and inline calculators pass through without rewriting their arguments", async t => {
  const f = await fixture(t);
  for (const [name, args] of [
    ["Crossref_get_work", { doi: "10.1038/nature12373" }],
    ["Reactome_get_pathway", { stId: "R-HSA-73817" }],
    ["PubChem_get_substances_by_source", { source: "ChEMBL" }],
    ["PubChem_get_compound_properties_by_CID", { cid: 2244, properties: ["MolecularWeight", "IUPACName"] }],
    ["OpenTargets_multi_entity_search_by_query_string", { queryString: 'Crohn disease (type 1)', entityNames: ["disease"] }],
    ["OpenFDA_search_drug_ndc", { search: 'generic_name:"acetyl salicylic acid" AND marketing_category:ANDA', limit: 1 }],
    ["BioRxiv_get_preprint", { doi: "2023.12.01.569554" }],
    ["DailyMed_get_spl_history", { setid: "43c94480-78d1-4a23-91d4-1d49fea72cb7" }],
    ["DrugCentral_get_drug", { chem_id: "metformin hydrochloride" }],
    ["CPIC_search_gene_drug_pairs", { gene_symbol: "CYP2D6", cpiclevel: "B/C" }],
    ["HGNC_search_genes", { query: "BRCA*", search_field: "symbol" }],
    ["MonarchV3_phenotype_profile_compare", { subjects: ["HP:0001250"], objects: ["HP:0000252"] }],
    ["MyChem_query_chemicals", { query: "drugbank.id:DB00945", fields: "_id,drugbank.name,chebi" }],
    ["MyVariant_query_variants", { query: "cadd.phred:>30" }],
    ["MyVariant_get_variant_annotation", { variant_id: "chr1:g.218631822G>A" }],
    ["EpiGraphDB_get_mendelian_randomization", { exposure_trait: "Body mass index", outcome_trait: "Type 2 diabetes" }],
    ["ROC_analysis", { scores: [0.1, 0.9], labels: [0, 1] }],
    ["DataQuality_assess", { data: [{ outcome: "a/b % # data" }] }],
  ]) {
    const body = execute(name, args);
    assert.equal((await f.request(body)).status, 200, name);
    assert.deepEqual(f.calls.findLast(call => call.body?.method === "tools/call").body.params, body.params);
  }
});

test("new path, operation and file restrictions are enforced before calling the sidecar", async t => {
  const f = await fixture(t);
  for (const [name, args] of [
    ["openalex_get_work", { openalex_id: "W123" }],
    ["ICD11_get_entity", { entity_id: "123" }],
    ["execute_tool", { tool_name: "list_tools" }],
    ["Crossref_get_work", { doi: "10.1038/../outside" }],
    ["Reactome_get_pathway", { stId: "R-HSA-73817/extra" }],
    ["ensembl_get_variation", { variant_id: "rs429358?extra" }],
    ["ChEMBL_get_molecule", { molecule_chembl_id: "CHEMBL25%20" }],
    ["cBioPortal_get_copy_number_alterations", { study_id: "brca_tcga", molecular_profile_id: "gistic#extra" }],
    ["PubChem_get_compound_properties_by_CID", { cid: 2244, properties: ["MolecularWeight", "invalid path"] }],
    ["MedRxiv_get_preprint", { doi: "10.1101/2021.04.29.21256344?cursor=1000" }],
    ["DailyMed_parse_dosing", { setid: "030d9bca-a934-6ef9-e063-6394a90a8277%2fextra" }],
    ["DrugCentral_search", { query: "aspirin OR metformin" }],
    ["CPIC_search_gene_drug_pairs", { gene_symbol: "not.eq.CYP2D6" }],
    ["HGNC_fetch_gene_by_symbol", { symbol: "TP53/extra" }],
    ["MonarchV3_phenotype_profile_compare", { subjects: ["HP:0001250", "HP:0000252/extra"], objects: ["HP:0001263"] }],
    ["MyVariant_get_variant_annotation", { variant_id: "chr1:g.218631822G>A?extra" }],
    ["MyChem_query_chemicals", { query: "aspirin", fields: "drugbank.*" }],
    ["ClinGen_search_actionability", { gene: "BRCA1" }],
    ["ols_search_terms", { query: "diabetes", operation: "get_term_children" }],
    ["ROC_analysis", { csv_path: "/tmp/scores.csv" }],
    ["DataQuality_assess", { data: "/tmp/data.csv" }],
  ]) {
    assert.equal((await f.request(execute(name, args))).status, 400, name);
  }
  assert.equal(f.calls.length, 0);
});


test("fields the 1.5.14 clients put into provider paths accept their identifiers and refuse crafted paths", async t => {
  const f = await fixture(t);
  for (const [name, args] of [
    ["NCIThesaurus_get_parents", { code: "C1647" }],
    ["geo_list_supplementary_files", { accession: "GSE42657" }],
    ["geo_list_supplementary_files", { accession: "gsm1048945" }],
    ["EnsemblPheno_get_by_region", { species: "homo_sapiens", region: "17:7661779-7687538" }],
    ["MonarchV3_get_mappings", { entity_id: "MONDO:0005148" }],
    ["PubChemBioAssay_get_assay_summary", { aid: 1259393 }],
    ["alphafold_get_summary", { uniprot_id: "P04637" }],
    ["FAERS_count_death_related_by_drug", { medicinalproduct: "aspirin", limit: 5 }],
  ]) {
    assert.equal((await f.request(execute(name, args))).status, 200, name);
  }
  const before = f.calls.length;
  for (const [name, args] of [
    ["NCIThesaurus_get_parents", { code: "../x" }],
    ["NCIThesaurus_get_parents", { code: "C1647/children" }],
    ["NCIThesaurus_get_parents", { code: "a/b?c=" }],
    ["geo_list_supplementary_files", { accession: "a/b?c=" }],
    ["geo_list_supplementary_files", { accession: "GSE42657/../../x" }],
    ["geo_list_supplementary_files", { accession: "GSE42657?x=1" }],
    ["EnsemblPheno_get_by_region", { species: "homo_sapiens/..", region: "17:1-2" }],
    ["MonarchV3_get_mappings", { entity_id: "MONDO:0005148/../x" }],
    ["Mondo_get_disease_phenotypes", { disease_id: "MONDO:1?x=1" }],
    ["PubChemBioAssay_get_assay_summary", { aid: "1/description" }],
    ["alphafold_get_summary", { accession: "P04637/../x" }],
    // From 1.5 these read the Orange Book files from a local path the sidecar does not hold.
    ["FDA_OrangeBook_get_patent_info", { appl_no: "020702" }],
  ]) {
    assert.equal((await f.request(execute(name, args))).status, 400, `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(f.calls.length, before, "a refused path never reaches the sidecar");
  const refused = await (await f.request(execute("NCIThesaurus_get_parents", { code: "../x" }))).json();
  assert.match(refused.error, /code must be an NCI Thesaurus concept code such as C3262/);
});

test("the second-pass sources accept their identifiers and bounded pages and refuse crafted paths", async t => {
  const f = await fixture(t);
  for (const [name, args] of [
    ["AMPSphere_get_amp", { accession: "AMP10.000_000" }],
    ["AMPSphere_search_amps", { habitat: "human gut", page_size: 20 }],
    ["AlphaMissense_get_protein_scores", { uniprot_id: "P04637", max_residues: 200, residue_offset: 0 }],
    ["AOPWiki_get_key_event", { event_id: 1497 }],
    ["ENAPortal_search_studies", { query: "tax_tree(9606)", limit: 1 }],
    ["MGnify_get_samples", { sample_accession: "ERS1231231" }],
    ["NCBIDatasets_get_gene", { gene_id: "7157" }],
    ["OMA_get_genome_pair_orthologs", { genome1: "HUMAN", genome2: "MOUSE", per_page: 5 }],
    ["PDBe_get_residue_listing", { pdb_id: "1cbs", chain_id: "A" }],
    ["RCSBGraphQL_get_structure_summary", { pdb_ids: "4HHB,1TUP" }],
    ["RCSBGraphQL_get_structure_summary", { pdb_ids: ["4HHB", "1TUP"] }],
    ["ReMap_list_datasets_for_target", { target: "FOXA1", taxid: 9606 }],
    ["SwissLipids_get_lipid", { entity_id: "SLM:000000510" }],
    ["pdbe_get_entry_secondary_structure", { pdb_id: "1cbs" }],
  ]) {
    assert.equal((await f.request(execute(name, args))).status, 200, `${name} ${JSON.stringify(args)}`);
  }
  const before = f.calls.length;
  for (const [name, args] of [
    ["AMPSphere_get_amp", { accession: "../x" }],
    ["AMPSphere_get_amp_features", { accession: "a/b?c=" }],
    ["AMPSphere_search_amps", { page_size: 100000 }],
    // Without a page the client asks the provider once per residue of the whole protein.
    ["AlphaMissense_get_protein_scores", { uniprot_id: "P04637" }],
    ["AlphaMissense_get_protein_scores", { uniprot_id: "P04637", max_residues: 0 }],
    ["AlphaMissense_get_protein_scores", { uniprot_id: "P04637", max_residues: 201 }],
    ["AlphaMissense_get_protein_scores", { uniprot_id: "P04637/../x", max_residues: 10 }],
    ["AOPWiki_get_key_event", { event_id: "1497.json?x=1" }],
    // 0 asks ENA for every matching record.
    ["ENAPortal_search_studies", { query: "tax_tree(9606)", limit: 0 }],
    ["MGnify_get_samples", { sample_accession: "ERS1/../../studies" }],
    ["NCBIDatasets_get_gene", { gene_id: "7157/orthologs" }],
    ["OMA_get_genome_pair_orthologs", { genome1: "HUMAN/x", genome2: "MOUSE" }],
    ["PDBe_get_residue_listing", { pdb_id: "1cbs", chain_id: "A/../../x" }],
    ["RCSBGraphQL_get_structure_summary", { pdb_id: '4HHB"]) { x } #' }],
    ["RCSBGraphQL_get_structure_summary", { pdb_ids: ["4HHB", "1TUP\"]"] }],
    ["ReMap_list_datasets_for_target", { target: "FOXA1&taxid=1" }],
    // It downloads and decompresses every dataset's whole BED file.
    ["ReMap_list_datasets_for_target", { target: "FOXA1", count_peaks: true }],
    ["SGD_get_literature", { locus: "ACT1/../../x" }],
    ["UniBind_get_dataset", { dataset_id: "a/b?c=" }],
    ["FourDN_get_download_url", { file_accession: "4DNFI1234567" }],
    ["OncoKB_annotate_variant", { gene: "BRAF", variant: "V600E" }],
  ]) {
    assert.equal((await f.request(execute(name, args))).status, 400, `${name} ${JSON.stringify(args)}`);
  }
  assert.equal(f.calls.length, before, "a refused path never reaches the sidecar");
  const refused = await (await f.request(execute("ENAPortal_search_studies", { query: "x", limit: 0 }))).json();
  assert.match(refused.error, /limit must be a whole number from 1 to 200/);
  const unpaged = await (await f.request(execute("AlphaMissense_get_protein_scores", { uniprot_id: "P04637" }))).json();
  assert.match(unpaged.error, /max_residues must be a whole number from 1 to 200; continue with residue_offset/);
});

test("a refused argument is named with the tool's own parameters or the form it must take", async t => {
  // Lab round 2026-12-03: a run sent `efo_trait` for `trait_id` and `exposure` for `exposure_trait`, was told only that
  // the source was unavailable, and gave the public-data route up. The refusal now says what to correct.
  const f = await fixture(t);
  const refusal = async (name, args) => {
    const response = await f.request(execute(name, args));
    assert.equal(response.status, 400, name);
    const body = await response.json();
    assert.equal(body.code, "tooluniverse_request_invalid");
    return body.error;
  };
  const unknown = await refusal("gwas_get_study_by_id", { efo_trait: "coronary heart disease", limit: 20 });
  assert.match(unknown, /takes no efo_trait, limit\. Its parameters: study_id, accession_id/);
  assert.match(unknown, /get_tool_info/);
  assert.doesNotMatch(unknown, /coronary/, "a value the run sent is not echoed");
  assert.match(await refusal("EpiGraphDB_get_mendelian_randomization", { exposure: "IL6R", outcome: "CHD" }),
    /Its parameters: exposure_trait, outcome_trait, pval_threshold/);
  assert.match(await refusal("gwas_get_study_by_id", { study_id: "coronary heart disease" }), /study_id must be one identifier/);
  assert.match(await refusal("ROC_analysis", { "bad name!": 1 }), /takes no \(unreadable name\)/);
  assert.match(await refusal("Not_a_tool", {}), /find one with grep_tools/);
  assert.equal(f.calls.length, 0);
});

test("tool information exposes the same safe argument surface execution accepts", async t => {
  const f = await fixture(t, { info: true });
  const response = await f.request({ method: "tools/call", params: { name: "get_tool_info", arguments: { tool_names: "EuropePMC_search_articles" } } });
  const result = (await response.json()).result;
  const info = JSON.parse(result.content[0].text);
  assert.deepEqual(Object.keys(info.parameter.properties), ["query"]);
  assert.equal(info.parameter.additionalProperties, false);
  assert.equal(info.test_examples, undefined);
  assert.deepEqual(result.structuredContent, info);
});

test("discovery remains bounded literal search and never runs caller regular expressions", async t => {
  const f = await fixture(t);
  for (const args of [{ pattern: "(.+)+ZZZZ$", search_mode: "regex" }, { pattern: "x".repeat(1000) },
    { pattern: "drug", code: "unexpected" }, { pattern: "drug", limit: 1000000 }]) {
    assert.equal((await f.request({ method: "tools/call", params: { name: "grep_tools", arguments: args } })).status, 400);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.request({ method: "tools/call", params: { name: "grep_tools", arguments: { pattern: "(.+)+ZZZZ$", search_mode: "text" } } })).status, 200);
});


test("the declared MCP grep schema offers only the deployed literal mode", async t => {
  const f = await fixture(t);
  const result = (await (await f.request({ method: "tools/list" })).json()).result;
  const grep = result.tools.find(tool => tool.name === "grep_tools");
  assert.deepEqual(grep.inputSchema.properties.search_mode.enum, ["text"]);
  assert.equal(grep.inputSchema.properties.pattern.maxLength, 256);
});
