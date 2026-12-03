#!/usr/bin/env python3
"""Regenerate the admission catalogue from the pinned wheel and JSON-form YAML profile."""

import argparse
import ast
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
APP_CATALOGUE = HERE.parents[1] / "apps/server/src/toolUniverseCatalogue.json"
WHEEL_SHA256 = "7a09a88ce493dbd1411cd467464fe48dd84b16a05a94de9a469b6097c320fd3a"

# Decisions from the pinned clients, schemas and the 2026-12-03 production probe.
EXCLUDED_CATEGORIES = {
    "OpenAlex": "The pinned client reports that anonymous requests are rejected.",
    "medrxiv": "api.biorxiv.org was not in the reachability sample.",
    "biorxiv": "api.biorxiv.org was not in the reachability sample.",
    "adverse_event": "Runs an agent with provider credentials. Use openFDA or FAERS analytics.",
    "dailymed": "dailymed.nlm.nih.gov was not in the reachability sample.",
    "fda_gsrs": "gsrs.ncats.nih.gov was not in the reachability sample.",
    "drugcentral": "The pinned tool calls mychem.info, while the probe covered drugcentral.org.",
    "sider": "sideeffects.embl.de was not in the reachability sample.",
    "cpic": "api.cpicpgx.org was not in the reachability sample.",
    "gtopdb": "www.guidetopharmacology.org was not in the reachability sample.",
    "nci_drugdict": "The pinned CTS host (webapis.cancer.gov) was not in the reachability sample.",
    "go": "The pinned GOlr host was not in the reachability sample. QuickGO covers GO terms.",
    "hgnc": "rest.genenames.org was not in the reachability sample.",
    "mondo": "The pinned host is api.monarchinitiative.org, while the probe covered api-v3.monarchinitiative.org.",
    "monarch_v3": "The pinned host is api.monarchinitiative.org, while the probe covered api-v3.monarchinitiative.org.",
    "orphanet": "The pinned provider calls use a bundled RDcode key or the unprobed Orphadata host.",
    "panelapp": "panelapp.genomicsengland.co.uk was not in the reachability sample.",
    "clingen": "The pinned clinicalgenome.org subdomains were not in the reachability sample.",
}

EXCLUDED_TOOLS = {
    **dict.fromkeys(
        ("EuropePMC_get_fulltext", "EuropePMC_get_fulltext_snippets", "EuropePMC_get_full_text"),
        "Full-text and URL retrieval belongs to the managed source gateway.",
    ),
    **dict.fromkeys(
        ("MyVariant_query_variants", "MyVariant_get_variant_annotation", "MyVariant_get_pathogenicity_scores"),
        "myvariant.info was not in the reachability sample.",
    ),
    **dict.fromkeys(
        ("MyChem_query_chemicals", "MyChem_get_chemical_annotation"),
        "mychem.info was not in the reachability sample.",
    ),
    **dict.fromkeys(
        ("Ensembl_get_transcript_haplotypes", "ensembl_get_sequence", "ensembl_get_alignment",
         "UniProt_get_entry_by_accession", "UniProt_get_sequence_by_accession", "UniProt_get_uniparc_entry"),
        "Raw sequence retrieval falls outside this metadata catalogue.",
    ),
    "ensembl_vep_region": "This endpoint runs a predictor on a submitted allele.",
    "OpenTargets_get_target_enabling_packages_by_ensemblID": "Experimental enabling packages fall outside the evidence catalogue.",
    **dict.fromkeys(
        ("PubChem_get_CID_by_SMILES", "PubChem_search_compounds_by_substructure", "PubChem_search_compounds_by_similarity",
         "ChEMBL_search_substructure", "ChEMBL_search_similarity"),
        "These templates interpolate unescaped SMILES whose syntax includes URL delimiters.",
    ),
    "ChEMBL_search_similar_molecules": "Parses caller-supplied SMILES in a native library and interpolates them into a provider path.",
    **dict.fromkeys(
        ("PubChem_get_compound_2D_image_by_CID", "ChEMBL_get_molecule_image"),
        "Image payloads are outside this data and calculator catalogue.",
    ),
    "geo_list_supplementary_files": "ftp.ncbi.nlm.nih.gov was not in the reachability sample.",
    "gwas_get_snps_for_gene": "The pinned tool calls a retired GWAS REST v1 path.",
    "G2P_download_panel": "Panel downloads belong to the managed source gateway.",
    "NHANES_download_and_parse": "Reads and parses whole XPT files before applying the output row limit.",
    "MedlinePlus_search_topics_by_keyword": "wsearch.nlm.nih.gov was not in the reachability sample.",
    **dict.fromkeys(
        ("MedlinePlus_get_genetics_condition_by_name", "MedlinePlus_get_genetics_gene_by_name", "MedlinePlus_get_genetics_index"),
        "medlineplus.gov was not in the reachability sample (the Connect subdomain was).",
    ),
    **dict.fromkeys(
        ("ICD11_search_diseases", "ICD11_get_entity", "ICD11_browse_hierarchy"),
        "The ICD-11 client needs a WHO OAuth account. ICD-10-CM uses the public NLM API.",
    ),
}

OMIT_PARAMETERS = {
    "EuropePMC_search_articles": {"enrich_missing_abstract", "extract_terms_from_fulltext", "fulltext_terms"},
    "ROC_analysis": {"csv_path", "score_col", "label_col"},
    "UniProt_search": {"fields"},  # The default projection serves metadata. Callers could request sequence.
}

# Additional path arguments found in Python rather than literal endpoint templates.
# Inspect these implementations alongside the templates on any wheel update.
PATH_PARAMETERS = {
    "ChEMBL_get_molecule": "molecule_chembl_id",
    "ClinicalTrials_get_study": "nct_id",
    "ensembl_get_variation": "variant_id",
    "RxNorm_get_drug_info": "rxcui",
    "RxNorm_get_related_drugs": "rxcui",
    "Crossref_check_retraction": "doi",
    "CTIS_get_trial": "ct_number",
    "FinnGen_get_phenotype": "phenocode",
    "FinnGen_get_variant_finemapping": "variant",
    "FinnGen_get_region_associations": "phenocode region",
    "gwas_get_association_by_id": "association_id",
    "gwas_get_study_by_id": "study_id accession_id",
    "gwas_get_snp_by_id": "rs_id",
    "GWASSumStats_get_trait_studies": "trait_id",
    "GWASSumStats_get_region_associations": "chromosome",
    "QuickGO_get_term_detail": "go_id",
    "QuickGO_get_term_children": "go_id",
    "MyGene_get_gene_annotation": "gene_id",
    "HPA_get_comprehensive_gene_details_by_ensembl_id": "ensembl_id",
    "HPA_get_cancer_prognostics_by_gene": "ensembl_id",
    "HPA_get_rna_expression_in_specific_tissues": "ensembl_id",
    "HPA_get_gene_basic_info_by_ensembl_id": "ensembl_id",
    "HPA_get_gene_tsv_data_by_ensembl_id": "ensembl_id",
    "HPO_get_term": "term_id",
    "HPO_get_term_hierarchy": "term_id direction",
    "HPO_get_genes_by_phenotype": "term_id",
    "HPO_get_diseases_by_phenotype": "term_id",
    "HPO_get_disease_annotations": "disease_id",
    "kegg_search_pathway": "keyword",
    "kegg_get_pathway_info": "pathway_id",
    "kegg_find_genes": "organism keyword",
    "kegg_get_gene_info": "gene_id",
    "cBioPortal_get_copy_number_alterations": "molecular_profile_id",
    "ols_get_ontology_info": "ontology_id ontology",
    "ols_get_term_xrefs": "ontology",
    "ols_get_term_children": "ontology term_id term_iri",
    "ols_get_term_ancestors": "ontology term_id term_iri",
    "ols_find_similar_terms": "ontology term_id term_iri",
    **dict.fromkeys(("ols_get_efo_term", "ols_get_efo_term_children", "ols_get_efo_term_descendants"), "iri obo_id"),
    "PubChem_get_CID_by_compound_name": "compound_name",
    "PubChem_get_substances_by_source": "vendor",
    "PubChem_get_compound_properties_by_CID": "properties",
}

# BaseRESTTool encodes path values but DOI identifiers still need a literal slash
# to match their public identifier grammar. OLS double-encodes the term IRI.
PATH_GRAMMARS = {
    "doi": "doi",
    "iri": "ontologyTerm",
    "term_iri": "ontologyTerm",
    "cid": "positiveInteger",
    "sid": "positiveInteger",
    "aid": "positiveInteger",
    "rxcui": "positiveInteger",
}
TOOL_PATH_GRAMMARS = {
    "PubChem_get_compound_properties_by_CID": {"properties": "identifierList"},
    "PubChem_get_compound_xrefs_by_CID": {"xref_types": "identifierList"},
    "Reactome_list_top_pathways": {"species": "pathLabel"},
    "Reactome_get_events_hierarchy": {"species": "pathLabel"},
    "kegg_search_pathway": {"keyword": "pathLabel"},
    "kegg_find_genes": {"keyword": "pathLabel"},
    "PubChem_get_CID_by_compound_name": {"name": "pathLabel", "compound_name": "pathLabel"},
    "PubChem_get_substances_by_source": {"source": "pathLabel", "vendor": "pathLabel"},
    "Crossref_get_funder": {"funder_id": "funderId"},
}


def read_json(wheel, name):
    return json.loads(wheel.read(f"tooluniverse/data/{name}"))


def read_category_files(wheel):
    config = ast.parse(wheel.read("tooluniverse/default_config.py"))
    files = next(node.value for node in config.body if isinstance(node, ast.Assign)
                 and any(isinstance(target, ast.Name) and target.id == "default_tool_files" for target in node.targets))
    return {ast.literal_eval(category): ast.literal_eval(path.args[-1])
            for category, path in zip(files.keys, files.values, strict=True)}


def path_rules(tool, allowed):
    name = tool["name"]
    fields = tool.get("fields", {})
    paths = set()
    for config in (tool, fields):
        for key in ("endpoint", "endpoint_path", "tool_url"):
            template = config.get(key, "")
            paths.update(re.findall(r"\{(\w+)\}", template.partition("?")[0]))
    paths.update(alias for alias, canonical in fields.get("path_aliases", {}).items() if canonical in paths)
    paths.update(PATH_PARAMETERS.get(name, "").split())
    fallback = "identifier"
    if tool["type"] == "PubChemToxTool":
        paths.update(("cid", "compound_name"))
        fallback = "pathLabel"
    return {key: TOOL_PATH_GRAMMARS.get(name, {}).get(key, PATH_GRAMMARS.get(key, fallback))
            for key in allowed if key in paths}


def build_catalogue(wheel_path):
    with wheel_path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest != WHEEL_SHA256:
        raise ValueError("ToolUniverse wheel digest differs from the reviewed pin")
    version = re.search(r"^ARG TOOLUNIVERSE_VERSION=(\S+)$", (HERE / "Dockerfile").read_text(), re.M)[1]
    profile = json.loads((HERE / "profile.yaml").read_text())
    selection = profile["tools"]
    categories = selection["categories"]
    excludes = set(selection["exclude_tools"])
    if not categories or len(set(categories)) != len(categories) or selection["exclude_tool_types"] or profile["sources"]:
        raise ValueError("The profile must name unique built-in categories and explicit tool exclusions")
    if set(categories) & EXCLUDED_CATEGORIES.keys() or excludes != EXCLUDED_TOOLS.keys():
        raise ValueError("The profile disagrees with the category and tool exclusions")

    result = {
        "version": version,
        "wheelSha256": digest,
        "excludedCategories": EXCLUDED_CATEGORIES,
        "excludedTools": EXCLUDED_TOOLS,
        "categories": {},
        "parameters": {},
        "pathParameters": {},
        "operations": {},
    }
    seen_names = set()
    with ZipFile(wheel_path) as wheel:
        if f"tooluniverse-{version}.dist-info/METADATA" not in wheel.namelist():
            raise ValueError("Wheel version differs from the sidecar's Docker pin")
        files = read_category_files(wheel)
        if EXCLUDED_CATEGORIES.keys() - files.keys():
            raise ValueError("An excluded category is missing from the wheel")
        catalogued_keys = read_json(wheel, "api_keys_catalog.json")
        keyed_files = {file for key in catalogued_keys if key["requirement"] == "required" for file in key["used_by"]}
        for category in categories:
            admitted = result["categories"][category] = []
            for tool in read_json(wheel, files[category]):
                name = tool["name"]
                if name in seen_names:
                    raise ValueError(f"Duplicate name in selected categories: {name}")
                seen_names.add(name)
                if name in excludes:
                    continue
                if tool.get("required_api_keys") or files[category] in keyed_files:
                    raise ValueError(f"Credential-bearing tool in public catalogue: {name}")
                admitted.append(name)
                if category == "compact_mode":
                    continue
                schema = tool["parameter"]
                properties = schema["properties"]
                omitted = OMIT_PARAMETERS.get(name, set())
                if omitted - properties.keys() or omitted.intersection(schema.get("required", [])):
                    raise ValueError(f"Invalid parameter omissions for {name}")
                allowed = result["parameters"][name] = [key for key in properties if key not in omitted]
                rules = path_rules(tool, allowed)
                if rules:
                    result["pathParameters"][name] = rules
                operation = properties.get("operation", {})
                fixed = operation.get("const")
                if fixed is None and len(operation.get("enum", [])) == 1:
                    fixed = operation["enum"][0]
                if fixed is not None:
                    result["operations"][name] = fixed
            if not admitted:
                raise ValueError(f"No admitted tools in category: {category}")
    if excludes - seen_names:
        raise ValueError(f"Excluded tools absent from the selected files: {sorted(excludes - seen_names)}")
    return result


def generated_files(catalogue):
    counts = {name: len(tools) for name, tools in catalogue["categories"].items()}
    totals = {"total_categories": len(counts), "total_tools": sum(counts.values()), "categories": counts}
    sidecar = HERE / "sidecar.py"
    source, replaced = re.subn(r"(?ms)^CATALOGUE = \{.*?^\}\n", f"CATALOGUE = {json.dumps(totals, indent=4)}\n", sidecar.read_text())
    if replaced != 1:
        raise ValueError("Expected one generated CATALOGUE block in sidecar.py")
    return {APP_CATALOGUE: json.dumps(catalogue, indent=2) + "\n", sidecar: source}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    parser.add_argument("--check", action="store_true", help="fail if a checked-in artifact differs")
    args = parser.parse_args()
    for file, content in generated_files(build_catalogue(args.wheel)).items():
        if not args.check:
            file.write_text(content)
        elif file.read_text() != content:
            parser.exit(1, f"Catalogue output is stale: {file.name}\n")


if __name__ == "__main__":
    main()
