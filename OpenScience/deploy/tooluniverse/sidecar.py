#!/usr/bin/env python3
"""Start the pinned restricted sidecar or check its authenticated MCP protocol."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import sys
import urllib.request

MCP_TOOLS = {"list_tools", "grep_tools", "get_tool_info", "execute_tool"}
CATALOGUE = {
    "total_categories": 120,
    "total_tools": 712,
    "categories": {
        "pubmed": 5,
        "EuropePMC": 3,
        "clinical_trials": 16,
        "fda_drug_label": 156,
        "compact_mode": 4,
        "crossref": 8,
        "retraction": 1,
        "icite": 2,
        "opencitations": 3,
        "pubtator": 2,
        "pubtator3_ext": 2,
        "litvar": 3,
        "openfda": 12,
        "openfda_labels": 3,
        "faers_analytics": 6,
        "fda_orange_book": 4,
        "isrctn": 3,
        "ctis": 3,
        "ChEMBL": 25,
        "pubchem": 17,
        "pubchem_tox": 8,
        "rxnorm": 1,
        "rxnorm_extended": 5,
        "rxclass": 5,
        "dgidb": 4,
        "unichem": 3,
        "opentarget": 60,
        "ensembl": 18,
        "clinvar": 3,
        "dbsnp": 3,
        "gnomad": 11,
        "ncbi_gene": 3,
        "biothings": 8,
        "uniprot": 15,
        "hpa": 14,
        "reactome": 20,
        "kegg": 5,
        "quickgo": 4,
        "string_network": 2,
        "gprofiler": 4,
        "Enrichr": 1,
        "cbioportal": 14,
        "gdc": 10,
        "geo": 4,
        "gwas": 11,
        "finngen": 4,
        "epigraphdb": 8,
        "hpo": 6,
        "gene2phenotype": 4,
        "EFO": 7,
        "ols": 8,
        "civic": 12,
        "who_gho": 3,
        "nhanes": 2,
        "medlineplus": 1,
        "clinical_tables": 4,
        "icd": 2,
        "meta_analysis": 1,
        "survival": 3,
        "epidemiology": 5,
        "roc_analysis": 1,
        "dose_response": 3,
        "clinical_calculators": 10,
        "data_quality": 1,
        "medrxiv": 1,
        "biorxiv": 1,
        "dailymed": 9,
        "fda_gsrs": 4,
        "drugcentral": 3,
        "cpic": 9,
        "hgnc": 5,
        "mondo": 3,
        "monarch_v3": 7,
        "panelapp": 3,
        "clingen": 5,
        "fda_drug_adverse_event": 11,
        "fda_drug_adverse_event_detail": 2,
        "nci_thesaurus": 1,
        "ada_aha_nccn": 1,
        "guidelines": 2,
        "pharmgkb": 1,
        "clinvar_submitted": 1,
        "ensembl_phenotype": 1,
        "gnomad_constraint": 1,
        "intact": 2,
        "pubchem_bioassay": 1,
        "cellosaurus": 1,
        "chebi": 1,
        "ppi": 1,
        "europepmc_annotations": 1,
        "mendelian_randomization": 1,
        "idmap": 1,
        "alphafold": 1,
        "alphamissense": 1,
        "ampsphere": 2,
        "ampsphere_record": 2,
        "aopwiki": 1,
        "biothings_gateway": 1,
        "europepmc_citations": 1,
        "ena_portal": 1,
        "fourdn": 1,
        "immport": 1,
        "mcsa": 1,
        "mgnify_expanded": 1,
        "ncbi_datasets": 1,
        "oma": 1,
        "open_genes": 1,
        "opennih": 1,
        "pdbe_api": 2,
        "pdbe_ligands": 1,
        "rcsb_graphql": 1,
        "remap": 1,
        "scanprosite": 1,
        "screen_ccre": 1,
        "semantic_scholar": 1,
        "semantic_scholar_ext": 1,
        "sgd_protein": 1,
        "swisslipids": 1,
        "unibind": 2,
        "opentarget_genetics": 2
    }
}
MAX_REPLY_BYTES = 2 * 1024 * 1024
KEYLESS_PROVIDER_ENV = ("NCBI_API_KEY", "FDA_API_KEY", "OPENFDA_API_KEY")


def remove_provider_credentials():
    # The selected APIs support public access. Their upstream clients can echo
    # query-string keys in response URLs, so this sidecar deliberately has none.
    for name in KEYLESS_PROVIDER_ENV:
        os.environ.pop(name, None)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


def read_token(file):
    descriptor = os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(descriptor, "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 257:
            raise ValueError("Credential must be a regular file")
        token = handle.read(257).decode("ascii").strip()
    if not re.fullmatch(r"[A-Za-z0-9_-]{32,256}", token):
        raise ValueError("Invalid service credential")
    return token


def parse_reply(raw, request_id):
    if raw.lstrip().startswith(b"{"):
        candidates = [json.loads(raw)]
    else:
        candidates = [json.loads(line[5:].strip()) for line in raw.decode().splitlines() if line.startswith("data:")]
    for message in candidates:
        if message.get("jsonrpc") == "2.0" and message.get("id") == request_id:
            if "error" in message or "result" not in message:
                raise ValueError("MCP returned an error")
            return message["result"]
    raise ValueError("MCP did not return the requested response")


def request(body, headers, method="POST", timeout=3):
    outgoing = urllib.request.Request("http://127.0.0.1:8080/mcp", data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
    with urllib.request.build_opener(NoRedirect()).open(outgoing, timeout=timeout) as response:
        raw = response.read(MAX_REPLY_BYTES + 1)
        session = response.headers.get("Mcp-Session-Id")
    if len(raw) > MAX_REPLY_BYTES:
        raise ValueError("MCP response too large")
    return (parse_reply(raw, body["id"]) if body is not None and "id" in body else None), session


@contextmanager
def mcp_session(token):
    headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    initialized, session = request({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": {"name": "evimed-readiness", "version": "1"}}}, headers)
    if not initialized.get("protocolVersion"):
        raise ValueError("MCP initialization failed")
    if session:
        headers["Mcp-Session-Id"] = session
    headers["MCP-Protocol-Version"] = initialized["protocolVersion"]
    try:
        request({"jsonrpc": "2.0", "method": "notifications/initialized"}, headers)
        yield headers
    finally:
        if session:
            try:
                request(None, headers, method="DELETE")
            except Exception:
                pass  # Session cleanup is best effort; the probe's verdict stands.


def check(token, full=False):
    with mcp_session(token) as headers:
        listed, _ = request({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}, headers)
        if {tool["name"] for tool in listed.get("tools", [])} != MCP_TOOLS:
            raise ValueError("Unexpected MCP tools")
        result = {"ready": True, "tools": len(MCP_TOOLS)}
        if full:
            called, _ = request({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {
                "name": "list_tools", "arguments": {"mode": "categories"}}}, headers)
            totals = read_catalogue_counts(called)
            if totals != CATALOGUE:
                raise ValueError("The restricted catalogue did not load")
            result["catalogue"] = totals["total_tools"]
        return result


def read_catalogue_counts(result):
    text = "".join(item["text"] for item in result.get("content", []) if item.get("type") == "text")
    if result.get("isError"):
        raise ValueError("Cannot read the restricted catalogue")
    return json.loads(text)


def serve_command(token, workspace, host):
    workspace.mkdir(mode=0o700, parents=True, exist_ok=True)
    profile = workspace / "profile.yaml"
    shutil.copyfile(Path(__file__).with_name("profile.yaml"), profile)
    remove_provider_credentials()
    os.environ.update(TOOLUNIVERSE_API_TOKEN=token, TOOLUNIVERSE_HOME=str(workspace),
                      TOOLUNIVERSE_LAZY_LOADING="true", TOOLUNIVERSE_CACHE_PERSIST="false")
    return ["tooluniverse-smcp", "--transport", "http", "--host", host, "--port", "8080",
            "--compact-mode", "--no-search", "--max-workers", "1", "--exclude-categories", "tool_finder", "--load", str(profile)]


def main():
    token = read_token(os.environ.get("TOOLUNIVERSE_API_TOKEN_FILE", "/run/secrets/tooluniverse-api-token"))
    if sys.argv[1:] in (["check"], ["check", "--full"]):
        signal.alarm(9)
        print(json.dumps(check(token, full="--full" in sys.argv)))
        return
    if sys.argv[1:] != ["serve"]:
        raise ValueError("Expected serve or check [--full]")
    command = serve_command(token, Path("/home/tooluniverse/.tooluniverse"), "0.0.0.0")
    os.execvp(command[0], command)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # A readiness failure must not print a credential-bearing request.
        print(f"ToolUniverse startup/readiness failed: {type(error).__name__}", file=sys.stderr)
        sys.exit(1)
