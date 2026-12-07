#!/usr/bin/env python3
"""Smoke-test the restricted catalogue on Linux with the pinned package installed.

Run: python3 deploy/tooluniverse/probe_catalogue.py
The probe uses a disposable profile and a loopback sidecar on port 8080.
"""

import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
from urllib.error import URLError

from sidecar import CATALOGUE, check, mcp_session, read_catalogue_counts, request, serve_command

PROBES = {
    "pubmed": ("PubMed_get_article", {"pmid": "23456789"}),
    "EuropePMC": ("EuropePMC_search_articles", {"query": "EXT_ID:23456789", "limit": 1}),
    "clinical_trials": ("ClinicalTrials_get_study", {"nct_id": "NCT00000620"}),
    "fda_drug_label": ("FDA_get_brand_name_generic_name", {"drug_name": "aspirin", "limit": 1}),
    "crossref": ("Crossref_get_work", {"doi": "10.1038/nature12373"}),
    "retraction": ("Crossref_check_retraction", {"doi": "10.1038/nature12373"}),
    "icite": ("iCite_get_publications", {"pmids": "23456789"}),
    "opencitations": ("OpenCitations_get_citation_count", {"doi": "10.1038/nature12373"}),
    "pubtator": ("PubTator3_EntityAutocomplete", {"text": "TP53", "max_results": 1}),
    "pubtator3_ext": ("PubTator3_get_annotations", {"pmids": "23456789"}),
    "litvar": ("LitVar_search_variants", {"query": "rs429358"}),
    "openfda": ("OpenFDA_search_drug_ndc", {"search": "generic_name:aspirin", "limit": 1}),
    "openfda_labels": ("FDA_search_drug_labels", {"drug_name": "aspirin", "limit": 1, "max_section_chars": 200}),
    "faers_analytics": ("FAERS_filter_serious_events", {"drug_name": "aspirin", "seriousness_type": "hospitalization"}),
    "fda_orange_book": ("FDA_OrangeBook_search_drug", {"generic_name": "aspirin", "limit": 1}),
    "isrctn": ("ISRCTN_search_trials", {"query": "aspirin", "limit": 1}),
    "ctis": ("CTIS_search_trials", {"query": "aspirin", "limit": 1}),
    "ChEMBL": ("ChEMBL_get_molecule", {"chembl_id": "CHEMBL25"}),
    "pubchem": ("PubChem_get_compound_properties_by_CID", {"cid": 2244, "properties": ["MolecularWeight"]}),
    "pubchem_tox": ("PubChemTox_get_ghs_classification", {"cid": 2244}),
    "rxnorm": ("RxNorm_get_drug_names", {"drug_name": "aspirin"}),
    "rxnorm_extended": ("RxNorm_find_rxcui", {"drug_name": "aspirin"}),
    "rxclass": ("RxClass_get_drug_classes", {"rxcui": "1191", "limit": 1}),
    "dgidb": ("DGIdb_get_gene_druggability", {"genes": ["TP53"]}),
    "unichem": ("UniChem_search_compound", {"compound": "CHEMBL25", "type": "sourceID", "sourceID": 1}),
    "opentarget": ("OpenTargets_get_target_id_description_by_name", {"targetName": "TP53"}),
    "ensembl": ("ensembl_lookup_gene", {"gene_id": "TP53", "species": "homo_sapiens"}),
    "clinvar": ("ClinVar_get_variant_details", {"variant_id": "17661"}),
    "dbsnp": ("dbsnp_get_variant_by_rsid", {"rsid": "rs429358"}),
    "gnomad": ("gnomad_search_genes", {"query": "TP53"}),
    "ncbi_gene": ("NCBIGene_get_summary", {"id": "7157"}),
    "biothings": ("MyGene_get_gene_annotation", {"gene_id": "7157", "fields": "symbol,name"}),
    "uniprot": ("UniProt_get_recommended_name_by_accession", {"accession": "P04637"}),
    "hpa": ("HPA_search_genes_by_query", {"search_query": "TP53", "max_results": 1}),
    "reactome": ("Reactome_get_pathway", {"stId": "R-HSA-73817"}),
    "kegg": ("kegg_get_pathway_info", {"pathway_id": "hsa04115"}),
    "quickgo": ("QuickGO_get_term_detail", {"go_id": "GO:0006915"}),
    "string_network": ("STRING_get_interaction_partners", {"identifiers": "TP53", "species": 9606, "limit": 1}),
    "gprofiler": ("gProfiler_convert_ids", {"gene_list": "TP53", "organism": "hsapiens", "target_namespace": "ENSG"}),
    "Enrichr": ("enrichr_gene_enrichment_analysis", {"gene_list": ["TP53", "MDM2"], "libs": ["KEGG_2021_Human"]}),
    "cbioportal": ("cBioPortal_get_cancer_studies", {"limit": 1}),
    "gdc": ("GDC_list_projects", {"program": "TCGA", "size": 1}),
    "geo": ("geo_search_datasets", {"query": "TP53", "organism": "Homo sapiens", "limit": 1}),
    "gwas": ("gwas_get_associations_for_snp", {"rs_id": "rs429358", "size": 1}),
    "finngen": ("FinnGen_get_phenotype", {"phenocode": "I9_HYPTENS"}),
    "epigraphdb": ("EpiGraphDB_search_gene", {"gene_name": "TP53", "limit": 1}),
    "hpo": ("HPO_get_term", {"term_id": "HP:0001250"}),
    "gene2phenotype": ("G2P_get_gene", {"gene_symbol": "TP53"}),
    "EFO": ("ols_search_efo_terms", {"query": "diabetes", "rows": 1}),
    "ols": ("ols_get_ontology_info", {"ontology_id": "efo"}),
    "civic": ("civic_search_genes", {"name": "TP53", "limit": 1}),
    "who_gho": ("WHOGHO_search_indicators", {"filter": "IndicatorCode eq 'WHOSIS_000001'", "top": 1}),
    "nhanes": ("nhanes_search_datasets", {"search_term": "blood pressure", "year": "2017-2018", "limit": 1}),
    "medlineplus": ("MedlinePlus_connect_lookup_by_code", {"cs": "2.16.840.1.113883.6.90", "c": "E11.9"}),
    "clinical_tables": ("RxTerms_search_drugs", {"terms": "aspirin", "max_results": 1}),
    "icd": ("ICD10_get_code_info", {"code": "E11.9"}),
    "meta_analysis": ("MetaAnalysis_run", {"studies": [
        {"name": "Example A", "effect_size": 0.2, "se": 0.1},
        {"name": "Example B", "effect_size": 0.3, "se": 0.15},
    ], "method": "fixed"}),
    "survival": ("Survival_kaplan_meier", {"durations": [1, 3, 4], "event_observed": [1, 1, 0]}),
    "epidemiology": ("Epidemiology_nnt", {"control_rate": 0.2, "treatment_rate": 0.1}),
    "roc_analysis": ("ROC_analysis", {"scores": [0.1, 0.9, 0.4, 0.7], "labels": [0, 1, 0, 1]}),
    "dose_response": ("DoseResponse_fit_curve", {
        "concentrations": [0.1, 0.3, 1, 3, 10, 30], "responses": [99, 93, 75, 43, 13, 5],
    }),
    "clinical_calculators": ("ClinicalCalc_qSOFA", {"high_resp_rate": False, "altered_mentation": False, "low_sbp": False}),
    "data_quality": ("DataQuality_assess", {"data": [{"value": 1}, {"value": 2}, {"value": None}]}),
    "medrxiv": ("MedRxiv_get_preprint", {"doi": "10.1101/2021.04.29.21256344"}),
    "biorxiv": ("BioRxiv_get_preprint", {"doi": "10.1101/2023.12.01.569554"}),
    "dailymed": ("DailyMed_search_spls", {"drug_name": "aspirin", "pagesize": 1}),
    "fda_gsrs": ("FDAGSRS_search_substances", {"query": "aspirin", "limit": 1}),
    "drugcentral": ("DrugCentral_search", {"query": "metformin", "size": 1}),
    "cpic": ("CPIC_get_gene_info", {"symbol": "CYP2D6"}),
    "hgnc": ("HGNC_fetch_gene_by_symbol", {"symbol": "TP53"}),
    "mondo": ("Mondo_get_disease", {"disease_id": "MONDO:0005148"}),
    "monarch_v3": ("MonarchV3_get_entity", {"entity_id": "HGNC:11998"}),
    "panelapp": ("PanelApp_get_panel", {"panel_id": 504}),
    "clingen": ("ClinGen_get_variant_classifications", {"variant": "CA114360"}),
    "fda_drug_adverse_event": ("FAERS_count_death_related_by_drug", {"medicinalproduct": "aspirin", "limit": 5}),
    "fda_drug_adverse_event_detail": ("FAERS_search_serious_reports_by_drug", {"medicinalproduct": "aspirin", "limit": 1}),
    "nci_thesaurus": ("NCIThesaurus_get_parents", {"code": "C1647"}),
    "ada_aha_nccn": ("NCCN_list_patient_guidelines", {}),
    "guidelines": ("PubMed_Guidelines_Search", {"query": "hypertension", "limit": 1}),
    "pharmgkb": ("PharmGKB_get_variant_annotations", {"gene_id": "PA126", "limit": 1}),
    "clinvar_submitted": ("ClinVar_search_by_region", {"region": "chr7:155593770-155593780", "assembly": "GRCh37", "max_results": 1}),
    "ensembl_phenotype": ("EnsemblPheno_get_by_region", {"region": "17:7661779-7687538", "limit": 1}),
    "gnomad_constraint": ("gnomad_get_constraint", {"gene_symbol": "TP53"}),
    "intact": ("intact_search_interactions", {"query": "P04637", "max": 1}),
    "pubchem_bioassay": ("PubChemBioAssay_get_assay_summary", {"aid": 1259393}),
    "cellosaurus": ("cellosaurus_search_cell_lines", {"q": "id:HeLa", "size": 1, "fields": ["id", "ac"]}),
    "chebi": ("ChEBI_search", {"query": "caffeine", "limit": 1}),
    "ppi": ("STRING_map_identifiers", {"protein_ids": ["TP53"], "species": 9606, "limit": 1}),
    "europepmc_annotations": ("EuroPMCAnnot_get_annotations_by_type", {
        "article_ids": "PMC:PMC4353746", "annotation_type": "Chemicals", "page_size": 5,
    }),
    "mendelian_randomization": ("MR_estimate", {
        "beta_exposure": [0.1, 0.15, 0.08], "se_exposure": [0.02, 0.03, 0.02],
        "beta_outcome": [0.05, 0.08, 0.03], "se_outcome": [0.02, 0.02, 0.02],
    }),
    "idmap": ("OpenTargets_map_any_disease_id_to_all_other_ids", {"inputId": "MONDO_0005148"}),
    "alphafold": ("alphafold_get_summary", {"qualifier": "P04637"}),
    "alphamissense": ("AlphaMissense_get_protein_scores", {"uniprot_id": "P01116", "max_residues": 5}),
    "ampsphere": ("AMPSphere_search_amps", {"habitat": "human gut", "page_size": 1, "page": 0}),
    "ampsphere_record": ("AMPSphere_get_amp", {"accession": "AMP10.000_000"}),
    "aopwiki": ("AOPWiki_get_key_event", {"event_id": 18}),
    "biothings_gateway": ("BioThings_query", {"api": "repodb", "q": "drug.name:sildenafil", "size": 1}),
    "europepmc_citations": ("EPMC_get_citations", {"pmid": "25378148", "page": 1, "pageSize": 1}),
    "ena_portal": ("ENAPortal_search_studies", {"query": "tax_tree(9606)", "limit": 1}),
    "fourdn": ("FourDN_search_data", {"operation": "search", "query": "Hi-C", "item_type": "File", "limit": 1}),
    "immport": ("ImmPort_search_studies", {"query": "influenza vaccine", "limit": 1}),
    "mcsa": ("MCSA_search_enzymes", {"ec_number": "3.5.2", "max_pages": 1, "limit": 1}),
    "mgnify_expanded": ("MGnify_get_samples", {"page_size": 1}),
    "ncbi_datasets": ("NCBIDatasets_get_gene", {"gene_id": "7157"}),
    "oma": ("OMA_get_genome_pair_orthologs", {"genome1": "HUMAN", "genome2": "MOUSE", "per_page": 1}),
    "open_genes": ("OpenGenes_search_genes", {"limit": 1}),
    "opennih": ("OpenNIH_search_grants", {"query": "CRISPR", "fiscal_year_start": 2025, "fiscal_year_end": 2025, "limit": 1}),
    "pdbe_api": ("pdbe_get_entry_secondary_structure", {"pdb_id": "1cbs"}),
    "pdbe_ligands": ("PDBe_get_residue_listing", {"pdb_id": "4hhb", "chain_id": "A"}),
    "rcsb_graphql": ("RCSBGraphQL_get_structure_summary", {"pdb_id": "4HHB"}),
    "remap": ("ReMap_list_datasets_for_target", {"target": "FOXA1", "taxid": 9606}),
    "scanprosite": ("ScanProsite_find_proteins_with_motif", {"signature_ac": "PS00022", "max_results": 1}),
    "screen_ccre": ("SCREEN_search_cCREs_by_region", {"chrom": "chr8", "start": 127735000, "end": 127742000, "assembly": "GRCh38"}),
    "semantic_scholar": ("SemanticScholar_search_papers", {"query": "atrial fibrillation anticoagulation", "limit": 1}),
    "semantic_scholar_ext": ("SemanticScholar_search_authors", {"query": "Jennifer Doudna", "limit": 1}),
    "sgd_protein": ("SGD_get_literature", {"locus": "ACT1"}),
    "swisslipids": ("SwissLipids_get_lipid", {"entity_id": "SLM:000000510"}),
    "unibind": ("UniBind_search_datasets", {"operation": "search_datasets", "tf_name": "CTCF", "page_size": 1}),
    "opentarget_genetics": ("OpenTargets_get_variant_info", {"variantId": "19_44908684_T_C"}),
}


def call(headers, request_id, name, arguments, timeout=35):
    result, _ = request({"jsonrpc": "2.0", "id": request_id, "method": "tools/call",
                         "params": {"name": name, "arguments": arguments}}, headers, timeout=timeout)
    return result


def result_status(result):
    if result.get("isError"):
        return "error"
    payload = result.get("structuredContent")
    if payload is None:
        text = "".join(item["text"] for item in result.get("content", []) if item.get("type") == "text")
        if not text:
            return "empty"
        payload = json.loads(text)
    if isinstance(payload, dict) and (payload.get("error") or payload.get("status") in ("error", "failed")):
        return "error"
    return "ok"


def wait_until_ready(process, token):
    deadline = time.monotonic() + 90
    while process.poll() is None and time.monotonic() < deadline:
        try:
            check(token)
            return
        except (URLError, OSError, ValueError):
            time.sleep(0.5)
    raise RuntimeError("The local sidecar did not start")


def rss_kib(pid):
    line = next(line for line in Path(f"/proc/{pid}/status").read_text().splitlines() if line.startswith("VmRSS:"))
    return int(line.split()[1])


def report(category, status, result=None):
    size = len(json.dumps(result, ensure_ascii=False).encode()) if result is not None else 0
    print(f"{category} status={status} bytes={size}", flush=True)


def probe(process, token):
    wait_until_ready(process, token)
    failed = False
    with mcp_session(token) as headers:
        reply = call(headers, 3, "list_tools", {"mode": "categories"})
        counts = read_catalogue_counts(reply)
        print(f"rss_kib={rss_kib(process.pid)}", flush=True)
        for category, count in counts["categories"].items():
            print(f"{category} tools={count}", flush=True)
        failed = counts != CATALOGUE
        report("compact_mode", "catalogue_mismatch" if failed else "ok", reply)
        for number, (category, (name, arguments)) in enumerate(PROBES.items(), start=4):
            try:
                result = call(headers, number, "execute_tool", {"tool_name": name, "arguments": arguments})
                status = result_status(result)
                report(category, status, result)
            except (URLError, OSError, ValueError):
                status = "error"
                report(category, status)
            failed |= status != "ok"
    print(f"rss_kib_after_probes={rss_kib(process.pid)}", flush=True)
    return int(failed)


def main():
    if set(PROBES) != CATALOGUE["categories"].keys() - {"compact_mode"}:
        raise ValueError("The probe cases must cover every category")
    token = secrets.token_urlsafe(48)
    with tempfile.TemporaryDirectory(prefix="evimed-tooluniverse-probe-") as scratch:
        home = Path(scratch)
        command = serve_command(token, home / ".tooluniverse", "127.0.0.1")
        environment = {**os.environ, "HOME": str(home)}
        with subprocess.Popen(command, env=environment, cwd=home, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL) as process:
            try:
                return probe(process, token)
            finally:
                if process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()


if __name__ == "__main__":
    raise SystemExit(main())
