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
WHEEL_SHA256 = "6531832a07ef6051ff0716b6ab9abeac9f8b5abe9cf1a89a92d917fe70d32920"

# Decisions from the pinned clients, schemas and the 2026-12-03 and 2026-12-07 production probes.
EXCLUDED_CATEGORIES = {
    "OpenAlex": "The pinned client reports that anonymous requests are rejected.",
    "adverse_event": "Runs an agent with provider credentials. Use openFDA or FAERS analytics.",
    "sider": "sideeffects.embl.de answered production only with a redirect (2026-12-03); it answers on 2026-12-07, "
             "but every SIDER tool fails the Sage-Med-Harness screening below.",
    "gtopdb": "www.guidetopharmacology.org answered production with 401 (2026-12-03); it answers on 2026-12-07, "
              "but every GtoPdb tool fails the Sage-Med-Harness screening below.",
    "nci_drugdict": "The pinned CTS host (webapis.cancer.gov) answered production only with a redirect (2026-12-03).",
    "go": "The pinned GOlr host redirects; QuickGO covers GO terms.",
    "orphanet": "The pinned provider calls use a bundled RDcode key.",
    "gwas_sumstats": "www.ebi.ac.uk/gwas/summary-statistics/api answers 410 Gone from production (2026-12-03): the API is retired.",
    # The second pass over the Sage-passing tools (2026-12-07): no tool of these categories qualifies.
    "oncokb": "Keyless only in OncoKB's demo mode, which covers BRAF, TP53 and ROS1; every other gene needs an OncoKB "
              "account token. Its other tools fail the Sage-Med-Harness screening below.",
    "foldseek": "Submits a structure-similarity search job and downloads the query structure: computation, not a lookup. "
                "Its result tool fails the Sage-Med-Harness screening below.",
    "genebe": "Runs GeneBe's automated ACMG classifier on a submitted variant: a predictor, as ensembl_vep_region is.",
    "iupred3": "Runs the IUPred3 disorder predictor on the provider: computation, not a lookup.",
    "opsin": "Runs OPSIN's chemical-name parser to build a structure: computation, and chemistry rather than biomedical data.",
}

# Screening of tools first offered by 1.5.x (or not admitted before). Source: Sage-Med-Harness
# (Shanghai AI Lab) commit 55f66f2e, integrations/shusheng-qingnang/data/market-user-cards.json, the
# mcp:mims-harvard/tooluniverse/* cards for ToolUniverse 1.5.1, keyed by the lower-cased tool name.
# A tool is admitted only when (1) Sage catalogued it with the verdict "needs confirmation" (never
# "not recommended", never a tool Sage did not see); (2) its findings are only the package-wide ones
# (code execution, account keys, network use, unsafe loading and disabled certificate checks anywhere in
# the package, which this sidecar answers with isolation, no secrets and a per-tool allowlist), with no
# finding of its own; (3) every Sage quality score is at least 2 and their mean at least 3.0; and (4) our
# own rules hold: no key or account, no code or model execution, no caller-chosen URL or sidecar file,
# imports the image installs, biomedical, and every provider host answered production on 2026-12-07.
# A field the code puts into a provider path needs a closed grammar below. The verdicts file is not an
# input of this generator: what it decided is the profile's categories and the reasons below.
# A host that answers its root with 403 counts as answering when the API path the tool calls answered
# production on 2026-12-03 (rest.uniprot.org, api.ncbi.nlm.nih.gov/datasets/v2). A page size the pinned
# code leaves unbounded, or reads 0 as "every record", gets the boundedCount grammar.
SAGE_NOT_RECOMMENDED = "sage_not_recommended: Sage-Med-Harness advises against it (its documentation barely discloses network use)."
SAGE_LOW_QUALITY = "sage_low_quality: a Sage-Med-Harness quality score is below 2 or their mean below 3."
SAGE_TOOL_SPECIFIC_HIT = "sage_tool_specific_hit: Sage-Med-Harness found a risk in this tool's own code."
SAGE_UNSCREENED = "sage_unscreened: new after ToolUniverse 1.5.1, so Sage-Med-Harness has not screened it."

EXCLUDED_TOOLS = {
    "GWAS_search_associations_by_gene": "Calls the retired GWAS Catalog v1 REST API (410 Gone from production, 2026-12-03); "
                                        "gwas_search_associations reads v2.",
    **dict.fromkeys(
        ("EuropePMC_get_fulltext", "EuropePMC_get_fulltext_snippets", "EuropePMC_get_full_text",
         "SemanticScholar_get_pdf_snippets"),
        "Full-text and URL retrieval belongs to the managed source gateway.",
    ),
    **dict.fromkeys(
        ("Ensembl_get_transcript_haplotypes", "ensembl_get_sequence", "ensembl_get_alignment",
         "UniProt_get_entry_by_accession", "UniProt_get_sequence_by_accession", "UniProt_get_uniparc_entry"),
        "Raw sequence retrieval falls outside this metadata catalogue.",
    ),
    "ensembl_vep_region": "This endpoint runs a predictor on a submitted allele.",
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
    "gwas_get_snps_for_gene": "The pinned tool calls a retired GWAS REST v1 path.",
    "G2P_download_panel": "Panel downloads belong to the managed source gateway.",
    "NHANES_download_and_parse": "Reads and parses whole XPT files before applying the output row limit.",
    "MedlinePlus_search_topics_by_keyword": "wsearch.nlm.nih.gov was not in the 2026-12-03 sample; it answers on 2026-12-07. "
                                            + SAGE_LOW_QUALITY,
    **dict.fromkeys(
        ("MedlinePlus_get_genetics_condition_by_name", "MedlinePlus_get_genetics_gene_by_name", "MedlinePlus_get_genetics_index"),
        "medlineplus.gov was not in the 2026-12-03 sample (the Connect subdomain was); it answers on 2026-12-07. "
        + SAGE_LOW_QUALITY,
    ),
    **dict.fromkeys(
        ("ICD11_search_diseases", "ICD11_get_entity", "ICD11_browse_hierarchy"),
        "The ICD-11 client needs a WHO OAuth account. ICD-10-CM uses the public NLM API.",
    ),
    **dict.fromkeys(
        ("ClinGen_get_actionability_adult", "ClinGen_get_actionability_pediatric", "ClinGen_search_actionability"),
        "actionability.clinicalgenome.org was not in the 2026-12-03 sample; the pinned client records calls exceeding the gateway "
        "deadline, and Sage-Med-Harness advises against two of them and scores the third below its floor.",
    ),
    **dict.fromkeys(
        ("FDA_OrangeBook_get_patent_info", "FDA_OrangeBook_get_exclusivity"),
        "From 1.5 these read FDA's Orange Book data files from a local path (TOOLUNIVERSE_ORANGE_BOOK_DATA) the sidecar does not hold.",
    ),
    **dict.fromkeys(
        (
            "ACC_list_guidelines", "ADA_get_standards_section", "ADA_list_standards_sections", "ChEBI_get_compound",
            "ChEBI_get_ontology_children", "ChEBI_get_ontology_parents", "EnsemblPheno_get_by_gene",
            "EuroPMCAnnot_get_chemicals_from_article", "FAERS_count_drugs_by_drug_event",
            "FAERS_count_seriousness_by_drug_event", "FAERS_search_adverse_event_reports",
            "FAERS_search_reports_by_drug_and_reaction", "CTFPHC_search_guidelines",
            "NICE_Clinical_Guidelines_Search", "SIGN_list_guidelines", "SIGN_search_guidelines",
            "TRIP_Database_Guidelines_Search", "WHO_Guideline_Full_Text", "intact_get_interaction_details",
            "PharmGKB_get_clinical_annotations", "PharmGKB_get_dosing_guidelines", "PharmGKB_get_drug_details",
            "PharmGKB_search_drugs", "PharmGKB_search_genes", "STRING_functional_enrichment",
            "STRING_get_protein_interactions", "PubChemBioAssay_get_concise_activity_table",
            "PubChemBioAssay_search_by_gene",
        ),
        SAGE_NOT_RECOMMENDED,
    ),
    **dict.fromkeys(
        (
            "ADA_search_standards", "AHA_ACC_get_guideline", "AHA_ACC_search_guidelines", "AHA_list_guidelines",
            "NCCN_get_patient_guideline", "NCCN_search_guidelines", "alphafold_get_annotations",
            "alphafold_get_prediction", "cellosaurus_get_cell_line_info", "cellosaurus_query_converter",
            "HCPCS_search", "NPIProvider_search", "ClinVar_get_submitted_records", "EnsemblPheno_get_by_term",
            "EnsemblPheno_get_by_variant", "EuroPMCAnnot_get_article_annotations",
            "FAERS_count_additive_adverse_reactions", "FAERS_count_country_by_drug_event",
            "FAERS_count_drug_characterization", "FAERS_count_reactions_by_drug_event",
            "FAERS_count_reporter_qualification", "FAERS_search_reports_by_drug_and_outcome",
            "FAERS_search_reports_by_drug_combination", "CTFPHC_list_guidelines", "NICE_Guideline_Full_Text",
            "OpenAlex_Guidelines_Search", "WHO_Guidelines_Search", "OpenTargets_get_disease_ids_by_efoId",
            "OpenTargets_get_disease_ids_by_name", "intact_get_complex_details", "intact_get_interaction_network",
            "intact_get_interactions_by_complex", "intact_get_interactions_by_organism", "intact_get_interactor",
            "NCIThesaurus_get_children", "NCIThesaurus_get_concept", "NCIThesaurus_get_concept_maps",
            "NCIThesaurus_search", "PharmGKB_get_drug_label_annotations", "PharmGKB_get_gene_details",
            "PharmGKB_get_pathway", "PharmGKB_search_variants", "STRING_ppi_enrichment", "PubChemBioAssay_get_assay",
            "RxNorm_get_exact_concepts",
        ),
        SAGE_LOW_QUALITY,
    ),
    **dict.fromkeys(
        (
            "CMA_Guidelines_Search",
        ),
        SAGE_TOOL_SPECIFIC_HIT,
    ),
    **dict.fromkeys(
        (
            "EuropePMC_search_case_reports",
        ),
        SAGE_UNSCREENED,
    ),
    "FourDN_get_download_url": "Makes no request: it returns a download link that needs a 4DN account key.",
    # The second pass (2026-12-07): the tools of the categories it admitted that fail the screening.
    **dict.fromkeys(
        (
            "AlphaMissense_get_variant_score", "AlphaMissense_get_residue_scores", "AMPSphere_get_family",
            "AOPWiki_get_aop", "BioThings_list_apis", "BioThings_get_entity", "EuropePMC_get_article_datalinks",
            "ENAPortal_search_samples", "ENAPortal_count_records", "ENAPortal_search_runs_fastq",
            "FourDN_get_file_metadata", "FourDN_get_experiment_metadata", "MGnify_get_genome", "MGnify_search_genomes",
            "MGnify_list_biomes", "MGnify_get_study_detail", "MGnify_get_taxonomy", "MGnify_get_interpro",
            "NCBIDatasets_get_taxonomy", "OMA_get_protein", "OMA_get_orthologs", "OMA_get_protein_go",
            "OpenNIH_funding_trend", "OpenNIH_activity_code_distribution", "OpenNIH_ic_topic_cross", "OpenNIH_search",
            "pdbe_get_entry_publications", "RCSBGraphQL_get_polymer_entity", "ReMap_get_transcription_factor_binding",
            "ReMap_get_peaks_in_region", "ScanProsite_scan_protein", "SemanticScholar_get_author_papers",
            "SGD_get_protein_domains", "SGD_get_ptm_sites", "UniBind_list_tfs", "OpenTargets_get_variant_credible_sets",
            "OpenTargets_get_study_credible_sets", "OpenTargets_get_variant_pharmacogenomics",
        ),
        SAGE_NOT_RECOMMENDED,
    ),
    **dict.fromkeys(
        (
            "AMPSphere_get_amp_distributions", "AOPWiki_list_aops", "BioThings_get_metadata", "EPMC_get_references",
            "MCSA_get_entry", "MGnify_get_go_terms", "MGnify_list_analysis_downloads",
            "NCBIDatasets_get_gene_by_symbol", "NCBIDatasets_get_orthologs", "NCBIDatasets_suggest_taxonomy",
            "NCBIDatasets_get_genome_assembly", "NCBIDatasets_list_genomes_by_taxon",
            "NCBIDatasets_get_sequence_reports", "OMA_get_hog", "OMA_get_group", "OMA_resolve_xref",
            "OpenGenes_get_gene", "OpenNIH_get_pi_profile", "OpenNIH_get_institution_profile", "OpenNIH_funding_growth",
            "OpenNIH_fetch", "pdbe_get_entry_summary", "pdbe_get_entry_quality", "pdbe_get_entry_assemblies",
            "pdbe_get_entry_molecules", "pdbe_get_entry_status", "pdbe_get_entry_experiment",
            "pdbe_get_entry_observed_residues_ratio", "PDBe_get_structure_ligands", "RCSBGraphQL_get_ligand_info",
            "SCREEN_get_cCRE_by_accession", "SemanticScholar_get_paper", "SemanticScholar_get_author",
            "SemanticScholar_get_recommendations", "SemanticScholar_get_paper_citations",
            "SemanticScholar_get_paper_references", "SwissLipids_search", "SwissLipids_get_children",
            "OpenTargets_get_gwas_study", "OpenTargets_search_gwas_studies_by_disease",
            "OpenTargets_get_credible_set_detail", "OpenTargets_get_variant_transcript_consequences",
            "OpenTargets_get_credible_set_colocalisation",
        ),
        SAGE_LOW_QUALITY,
    ),
    **dict.fromkeys(
        (
            "AMPSphere_get_statistics", "AMPSphere_get_amp_coprediction", "AMPSphere_get_amp_metadata",
            "OpenNIH_source_status", "OpenNIH_rank_institutions", "OpenNIH_topic_trend",
            "OpenNIH_institution_concentration", "OpenNIH_mechanism_mix",
        ),
        SAGE_UNSCREENED,
    ),
}

# From 1.5 the key catalogue lists a key against a whole data file; these tool types in such a file read no key.
KEYLESS_TYPES_IN_KEYED_FILES = {
    "icd_tools.json": {"ICD10Tool"},  # ICD_CLIENT_ID/SECRET serve the excluded ICD-11 tools; ICD-10 reads NLM's public API.
}

OMIT_PARAMETERS = {
    "EuropePMC_search_articles": {"enrich_missing_abstract", "extract_terms_from_fulltext", "fulltext_terms"},
    "ROC_analysis": {"csv_path", "score_col", "label_col"},
    "UniProt_search": {"fields"},  # The default projection serves metadata. Callers could request sequence.
    "ReMap_list_datasets_for_target": {"count_peaks"},  # Downloads and decompresses every dataset's whole BED file.
}

# Additional arguments interpolated into paths or provider query expressions.
# Inspect the Python implementations and endpoint templates on any wheel update.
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
    **dict.fromkeys(("BioRxiv_get_preprint", "MedRxiv_get_preprint"), "doi server"),
    "DailyMed_get_spl_by_setid": "setid format",
    **dict.fromkeys(
        (
            "DailyMed_parse_adverse_reactions", "DailyMed_parse_dosing", "DailyMed_parse_contraindications",
            "DailyMed_parse_drug_interactions", "DailyMed_parse_clinical_pharmacology",
            "DailyMed_get_spl_media", "DailyMed_get_spl_history",
        ),
        "setid",
    ),
    **dict.fromkeys(("FDAGSRS_get_substance", "FDAGSRS_get_structure", "FDAGSRS_get_substance_relationships"), "unii"),
    # These clients construct provider query expressions as well as URL paths.
    "FDAGSRS_search_substances": "query substance_class",
    "DrugCentral_search": "query",
    **dict.fromkeys(("DrugCentral_get_drug", "DrugCentral_get_targets"), "chem_id"),
    "CPIC_get_gene_info": "symbol gene gene_symbol",
    "CPIC_get_drug_info": "name",
    "CPIC_get_gene_drug_pairs": "genesymbol gene_symbol gene",
    "CPIC_get_recommendations": "guideline_id drug drug_name",
    "CPIC_search_gene_drug_pairs": "genesymbol gene_symbol gene cpiclevel",
    "CPIC_get_alleles": "genesymbol",
    "HGNC_fetch_gene_by_symbol": "symbol",
    "HGNC_fetch_gene_by_id": "hgnc_id",
    "HGNC_search_genes": "query search_field",
    "HGNC_search_by_location": "location",
    "HGNC_fetch_gene_family_members": "gene_group_id",
    "Mondo_get_disease": "disease_id",
    **dict.fromkeys(("MonarchV3_get_entity", "MonarchV3_get_histopheno"), "entity_id"),
    "MonarchV3_phenotype_profile_compare": "subjects objects",
    **dict.fromkeys(("MyVariant_query_variants", "MyChem_query_chemicals"), "query fields"),
    **dict.fromkeys(("MyVariant_get_variant_annotation", "MyVariant_get_pathogenicity_scores"), "variant_id fields"),
    "MyChem_get_chemical_annotation": "chem_id fields",
    # 1.5.14: an empty mapping or phenotype list probes Monarch's /entity/{curie} with the raw identifier.
    "MonarchV3_get_mappings": "entity_id",
    "Mondo_get_disease_phenotypes": "disease_id",
    "NCIThesaurus_get_parents": "code",
    "geo_list_supplementary_files": "accession",
    "EnsemblPheno_get_by_region": "species region",
    "PubChemBioAssay_get_assay_summary": "aid",
    "alphafold_get_summary": "uniprot_id uniprot_accession accession",
    # The second pass (2026-12-07): the fields these clients put into a provider path (most of them unencoded),
    # the PDB ids RCSB writes into its GraphQL document, and the page sizes bounded below.
    "AlphaMissense_get_protein_scores": "uniprot_id max_residues",
    **dict.fromkeys(("AMPSphere_get_amp", "AMPSphere_get_amp_features"), "accession"),
    "AMPSphere_search_amps": "page_size",
    "AOPWiki_get_key_event": "event_id",
    "BioThings_query": "api",
    "ENAPortal_search_studies": "limit",
    "FourDN_search_data": "limit",
    "MGnify_get_samples": "sample_accession",
    "NCBIDatasets_get_gene": "gene_id",
    "OMA_get_genome_pair_orthologs": "genome1 genome2",
    "PDBe_get_residue_listing": "pdb_id chain_id",
    "RCSBGraphQL_get_structure_summary": "pdb_id pdb_ids",
    "ReMap_list_datasets_for_target": "target taxid",
    "ScanProsite_find_proteins_with_motif": "signature_ac",
    "SGD_get_literature": "locus",
    "SwissLipids_get_lipid": "entity_id",
    "UniBind_get_dataset": "dataset_id",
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
    "setid": "splSetId",
    "unii": "unii",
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
    **dict.fromkeys(("BioRxiv_get_preprint", "MedRxiv_get_preprint"), {"doi": "preprintDoi", "server": "preprintServer"}),
    "DailyMed_get_spl_by_setid": {"format": "splFormat"},
    "FDAGSRS_search_substances": {"query": "queryTerms", "substance_class": "gsrsSubstanceClass"},
    "DrugCentral_search": {"query": "queryTerms"},
    **dict.fromkeys(("DrugCentral_get_drug", "DrugCentral_get_targets"), {"chem_id": "queryTerms"}),
    "CPIC_get_drug_info": {"name": "pathLabel"},
    "CPIC_get_recommendations": {"guideline_id": "positiveInteger", "drug": "pathLabel", "drug_name": "pathLabel"},
    "CPIC_search_gene_drug_pairs": {
        "genesymbol": "geneSymbol", "gene_symbol": "geneSymbol", "gene": "geneSymbol", "cpiclevel": "cpicLevel",
    },
    "HGNC_search_genes": {"query": "hgncSearch"},
    "HGNC_fetch_gene_family_members": {"gene_group_id": "positiveInteger"},
    "MonarchV3_phenotype_profile_compare": {"subjects": "identifierList", "objects": "identifierList"},
    "PanelApp_get_panel": {"panel_id": "positiveInteger"},
    **dict.fromkeys(("MyVariant_query_variants", "MyChem_query_chemicals"), {"query": "biothingsQuery", "fields": "biothingsFields"}),
    **dict.fromkeys(
        ("MyVariant_get_variant_annotation", "MyVariant_get_pathogenicity_scores"),
        {"variant_id": "variantId", "fields": "biothingsFields"},
    ),
    "MyChem_get_chemical_annotation": {"fields": "biothingsFields"},
    "NCIThesaurus_get_parents": {"code": "nciCode"},
    "geo_list_supplementary_files": {"accession": "geoAccession"},
    # One provider request per residue, 20 at a time: a page keeps the call inside the gateway deadline.
    "AlphaMissense_get_protein_scores": {"max_residues": "boundedCount"},
    # 0 asks ENA for every matching record; the AMPSphere and 4DN page sizes have no upper bound.
    "AMPSphere_search_amps": {"page_size": "boundedCount"},
    **dict.fromkeys(("ENAPortal_search_studies", "FourDN_search_data"), {"limit": "boundedCount"}),
    "AOPWiki_get_key_event": {"event_id": "positiveInteger"},
    "NCBIDatasets_get_gene": {"gene_id": "positiveInteger"},
    "RCSBGraphQL_get_structure_summary": {"pdb_ids": "identifierList"},
    "ReMap_list_datasets_for_target": {"target": "geneSymbol", "taxid": "positiveInteger"},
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
                keyed_file = files[category] in keyed_files and tool["type"] not in KEYLESS_TYPES_IN_KEYED_FILES.get(files[category], ())
                if tool.get("required_api_keys") or keyed_file:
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
