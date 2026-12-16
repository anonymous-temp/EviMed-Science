"""Every R script the engine renders defines each function it calls (finding F-MR-R-1).

A block of the local-statistics template called ``decline_below_minimum`` and a
test that cut the block out of its template ran it in a script that never
defined it; the MR-PRESSO block called ``runs`` and the test that rendered it
swallowed the failure as "mr_presso skipped". Both are the same mistake: a
helper that is defined in one block and called in another. The helpers now live
in one prelude that every template starts with. This module proves it without
the real packages: it parses the rendered R text (R's own parser, base R only)
and requires every function called to be defined in the script, to be a formal
parameter, to be base R, or to be on the closed lists of TwoSampleMR, ggplot2,
jsonlite and the optional sensitivity packages.
"""
import os
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest
from hypothesis import example, given, settings, strategies as st

from mr_agent.models import ColumnMapping, DataSource, DataSourceType
from mr_agent.tools.mr_executor import (
    _build_local_both_script, _build_local_exposure_script, _build_local_outcome_script,
    _build_standard_script, _r_subprocess_env,
)
from r_scripts import templates

pytestmark = pytest.mark.skipif(shutil.which("Rscript") is None, reason="Rscript is unavailable")

# What R's grammar spells as calls.
SYNTAX = {
    "-", "::", ":::", "!", "(", "[", "[[", "{", "@", "*", "/", "&", "&&", "%in%", "^", "+", "<", "<-", "<<-",
    "<=", "==", ">", ">=", "||", "$", "break", "for", "function", "if", "next", "=", "|", "!=", ":", "~", "while",
}
BASE_R = {
    "colSums", "conditionMessage", "exists", "file.rename", "force", "inherits", "lm", "matrix",
    "numeric", "pmin", "proc.time", "replace", "rnorm", "row.names", "rowSums", "sample.int",
    "seq.int", "setTimeLimit", "sign", "summary",
    "abs", "all", "any", "as.character", "as.data.frame", "as.integer", "as.numeric", "c", "cat", "ceiling",
    "character", "colnames", "complete.cases", "data.frame", "dev.off", "exp", "file.exists", "file.path",
    "floor", "grepl", "I", "identical", "invisible", "is.data.frame", "is.finite", "is.list", "is.na",
    "is.null", "is.numeric", "isTRUE", "lapply", "length", "library", "list", "list.files", "logical",
    "max", "mean", "min", "names", "ncol", "nrow", "nzchar", "paste", "paste0", "pchisq", "pdf", "png",
    "pnorm", "print", "qnorm", "qt", "quit", "rbind", "read.csv", "rep", "requireNamespace", "return",
    "seq_along", "seq_len", "setdiff", "sprintf", "sqrt", "stop", "sum", "suppressWarnings", "Sys.setenv",
    "tolower", "tryCatch", "unique", "unlink", "unname", "vapply", "which", "write", "write.csv",
}
TWOSAMPLEMR = {
    "clump_data", "directionality_test", "extract_instruments", "extract_outcome_data", "format_data",
    "harmonise_data", "mr", "mr_forest_plot", "mr_funnel_plot", "mr_heterogeneity", "mr_leaveoneout",
    "mr_leaveoneout_plot", "mr_pleiotropy_test", "mr_scatter_plot", "mr_singlesnp",
}
JSONLITE = {"toJSON"}
GGPLOT2 = {"aes", "geom_errorbarh", "geom_point", "geom_vline", "ggplot", "ggsave", "labs", "theme_minimal"}
NAMESPACED = {
    "ieugwasr::set_opengwas_jwt", "MendelianRandomization::mr_conmix", "MendelianRandomization::mr_input",
    "MRPRESSO::mr_presso", "RadialMR::format_radial", "RadialMR::ivw_radial",
}
EXTERNAL = SYNTAX | BASE_R | TWOSAMPLEMR | JSONLITE | GGPLOT2

# Reads one R file at a time with R's parser and prints what it calls, defines and passes as formals.
PARSER_R = r'''
for (path in commandArgs(TRUE)) {
  exprs <- parse(path, keep.source = FALSE)
  called <- character(); defined <- character(); formal <- character(); namespaced <- character()
  walk <- function(e) {
    if (is.call(e)) {
      head <- e[[1]]
      if (is.symbol(head)) called <<- c(called, as.character(head))
      else if (is.call(head) && as.character(head[[1]])[1] %in% c("::", ":::"))
        namespaced <<- c(namespaced, paste0(as.character(head[[2]]), "::", as.character(head[[3]])))
      if (is.symbol(head) && as.character(head) %in% c("<-", "=", "<<-") && length(e) == 3L) {
        lhs <- e[[2]]; rhs <- e[[3]]
        if (is.symbol(lhs) && is.call(rhs) && identical(rhs[[1]], as.name("function")))
          defined <<- c(defined, as.character(lhs))
      }
      if (is.symbol(head) && as.character(head) == "function") formal <<- c(formal, names(e[[2]]))
    }
    if (is.call(e) || is.pairlist(e)) {
      parts <- as.list(e)
      for (i in seq_along(parts)) if (!identical(parts[[i]], quote(expr = ))) walk(parts[[i]])
    }
  }
  for (e in exprs) walk(e)
  cat("FILE", path, "\n")
  cat("CALLED", unique(called), "\n"); cat("DEFINED", unique(defined), "\n")
  cat("FORMAL", unique(formal), "\n"); cat("NAMESPACED", unique(namespaced), "\n")
}
'''


def _scratch() -> Path:
    base = os.environ.get("TMPDIR")
    return Path(tempfile.mkdtemp(dir=base))


def undefined_calls(scripts: dict[str, str]) -> dict[str, list[str]]:
    """For each script: the functions it calls that nothing in it or on the closed lists provides."""
    work = _scratch()
    try:
        parser = work / "parse_calls.R"
        parser.write_text(PARSER_R, encoding="utf-8")
        paths = []
        for name, text in scripts.items():
            path = work / f"{name}.R"
            path.write_text(text, encoding="utf-8")
            paths.append(str(path))
        completed = subprocess.run(
            ["Rscript", "--vanilla", str(parser), *paths],
            capture_output=True, text=True, timeout=120, env=_r_subprocess_env(),
        )
        assert completed.returncode == 0, completed.stderr  # also proves every script parses
        found: dict[str, list[str]] = {}
        current, facts = None, {}
        for line in completed.stdout.splitlines():
            key, _, rest = line.partition(" ")
            if key == "FILE":
                current, facts = Path(rest.strip()).stem, {}
                continue
            facts[key] = set(rest.split())
            if key == "NAMESPACED":
                provided = facts["DEFINED"] | facts["FORMAL"] | EXTERNAL
                missing = sorted((facts["CALLED"] - provided) | (facts["NAMESPACED"] - NAMESPACED))
                found[current] = missing
        assert set(found) == set(scripts), "the parser reported on a different set of scripts"
        return found
    finally:
        shutil.rmtree(work, ignore_errors=True)


def _local(path: str, *, mapping: ColumnMapping, effect_type: str, population: str | None,
           preclumped: bool, gwas_id: str = "ieu-a-2") -> DataSource:
    return DataSource(
        source_type=DataSourceType.LOCAL_FILE, file_path=path, gwas_id=gwas_id, column_mapping=mapping,
        effect_type=effect_type, population=population, instruments_preclumped=preclumped,
        clumping_provenance="supplied instruments" if preclumped else None,
    )


def render_every_template(*, outcome_type: str, exposure_type: str, population: str | None,
                          preclumped: bool, z_score: bool, log10p: bool, samplesize: bool,
                          thresholds: list[float], token: str) -> dict[str, str]:
    mapping = ColumnMapping(
        z_score_column="z" if z_score else None, log10p="lp" if log10p else None,
        samplesize="n" if samplesize else None,
    )
    exposure = _local("exposure.csv", mapping=mapping, effect_type=exposure_type, population=population,
                      preclumped=preclumped)
    outcome = _local("outcome.csv", mapping=mapping, effect_type=outcome_type, population=None, preclumped=False)
    out = Path("out")
    return {
        "standard": _build_standard_script("ieu-a-2", "ieu-a-7", out, token, thresholds, outcome_type,
                                            exposure_type, population),
        "local_exposure": _build_local_exposure_script(exposure, outcome, out, token, thresholds),
        "local_outcome": _build_local_outcome_script(exposure, outcome, out, token, thresholds),
        "local_both": _build_local_both_script(exposure, outcome, out, token, thresholds),
        "forest_summary": templates.MR_FOREST_SUMMARY_TEMPLATE.format(
            output_dir="out", result_csv_paths='"a.csv", "b.csv"', pair_labels='"x", "y"',
            **templates.forest_format_args([outcome_type, exposure_type]),
        ),
    }


EFFECT_TYPES = st.sampled_from(["binary", "continuous", "unknown"])


@settings(max_examples=40, deadline=None)
@example(outcome_type="binary", exposure_type="continuous", population="European", preclumped=False,
         z_score=False, log10p=False, samplesize=True, thresholds=[5e-8, 5e-6], token="")
@given(
    outcome_type=EFFECT_TYPES, exposure_type=EFFECT_TYPES,
    population=st.sampled_from([None, "European", "East Asian", "African American", 'odd "label" \\ x']),
    preclumped=st.booleans(), z_score=st.booleans(), log10p=st.booleans(), samplesize=st.booleans(),
    thresholds=st.lists(st.sampled_from([5e-8, 5e-6, 1e-5]), min_size=1, max_size=3, unique=True),
    token=st.sampled_from(["", "abc.def-ghi_jkl"]),
)
def test_F_MR_R_1_every_rendered_template_defines_every_function_it_calls(**arguments):
    scripts = render_every_template(**arguments)
    assert set(scripts) == {"standard", "local_exposure", "local_outcome", "local_both", "forest_summary"}
    assert undefined_calls(scripts) == {name: [] for name in scripts}


def test_F_MR_R_1_the_check_names_a_helper_a_script_does_not_define():
    # The pinned shape of the defect: a block that calls a helper defined elsewhere.
    missing = undefined_calls({
        "block": "note_skip <- function(a) cat(a)\ndecline_below_minimum(3)\nMRPRESSO::mr_presso()\nOther::fn()\n",
    })
    assert missing == {"block": ["Other::fn", "decline_below_minimum"]}


@pytest.mark.parametrize("name", [
    "_MR_DOWNSTREAM_BLOCK", "_DIRECTION_AND_OUTLIER_BLOCK", "_SENSITIVITY_BLOCK", "_PLOT_BLOCK",
    "_OPENGWAS_INSTRUMENTS_BLOCK",
])
def test_F_MR_R_1_a_block_cut_out_of_its_template_is_complete_with_the_prelude(name):
    arguments = {
        **templates.effect_format_args("binary", "continuous"),
        "exposure_label": "e", "outcome_label": "o", "exposure_id": "ieu-a-2", "thresholds": "5e-8",
        "ld_panel": "EUR", "ld_status": "matched", "ld_label": "European",
    }
    block = getattr(templates, name)
    script = templates._PRELUDE.format() + block.format(**arguments)
    assert undefined_calls({name.strip("_").lower(): script}) == {name.strip("_").lower(): []}
