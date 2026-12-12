"""Steiger and MR-PRESSO say what they found, or why there is nothing.

Production run mr-001 (BMI -> CAD, open GWAS Catalog data) reported no Steiger
direction ("replacement has length zero": the outcome file has no per-variant
sample size) and no MR-PRESSO outlier-corrected estimate (computed by
MR-PRESSO, never written). These tests run the shared R block and read its
files back through the engine's parser.
"""

import csv
import json
import math
import shutil
import subprocess

import pytest
from hypothesis import example, given, settings, strategies as st
from scipy import stats

import r_stub
from mr_agent.models import MRAnalysisResult
from mr_agent.tools.mr_executor import _parse_presso_csv, _parse_steiger_csv, _r_subprocess_env
from r_scripts.templates import _DIRECTION_AND_OUTLIER_BLOCK, _PRELUDE, effect_format_args


def _real_packages_installed() -> bool:
    if shutil.which("Rscript") is None:
        return False
    probe = 'quit(status=if(all(sapply(c("TwoSampleMR","MRPRESSO","jsonlite"), requireNamespace, quietly=TRUE))) 0 else 77)'
    return subprocess.run(["Rscript", "--vanilla", "-e", probe], env=_r_subprocess_env()).returncode == 0


# The stand-in (base R, tests/r_stub.py) runs everywhere; the real packages where they are installed.
ENGINES = [
    pytest.param("stand-in", marks=pytest.mark.skipif(shutil.which("Rscript") is None, reason="Rscript is unavailable")),
    pytest.param("real", marks=pytest.mark.skipif(not _real_packages_installed(),
                                                   reason="TwoSampleMR, MRPRESSO or jsonlite is not installed")),
]
BOTH_ENGINES = pytest.mark.parametrize("engine", ENGINES)

N_VARIANTS = 20


def _run_block(tmp_path, engine, *, outcome_type="binary", exposure_type="continuous", outcome_samplesize=True,
               case_counts=False, prevalence=False, outlier="none") -> dict:
    """Run the shared Steiger / MR-PRESSO block on a 20-variant fixture and return the skip list it wrote.

    ``outlier``: "none" (noise within about one standard error), "one" (rs6 sits 7.5 standard errors off the
    line) or "diffuse" (every variant 2.6 standard errors off, alternating in sign: a significant global test
    and no single variant that survives the Bonferroni correction).
    """
    exposure = tmp_path / "exposure.csv"
    outcome = tmp_path / "outcome.csv"
    alleles = [("A", "G"), ("C", "T"), ("A", "C"), ("G", "T")]
    header = ["SNP", "beta", "se", "effect_allele", "other_allele", "eaf", "pval", "samplesize"]
    with exposure.open("w", newline="") as e_handle, outcome.open("w", newline="") as o_handle:
        e_rows, o_rows = csv.writer(e_handle), csv.writer(o_handle)
        e_rows.writerow(header)
        o_rows.writerow(header + (["ncase", "ncontrol"] if case_counts else []))
        for index in range(N_VARIANTS):
            effect, other = alleles[index % 4]
            bx = 0.04 + 0.003 * index
            # Noise of about one standard error; the scenarios add what MR-PRESSO should find.
            noise = ((index * 7) % 5 - 2) * 0.002
            if outlier == "one" and index == 5:
                noise += 0.03
            if outlier == "diffuse":
                noise = 0.0105 if index % 2 == 0 else -0.0105
            by = 0.3 * bx + noise
            e_rows.writerow([f"rs{index + 1}", bx, 0.004, effect, other, 0.3, 1e-20, 300000])
            o_rows.writerow([f"rs{index + 1}", by, 0.004, effect, other, 0.3, 1e-3,
                             180000 if outcome_samplesize else "NA"] + ([20000, 160000] if case_counts else []))
    count_args = ', ncase_col="ncase", ncontrol_col="ncontrol"' if case_counts else ""
    packages = (
        'suppressMessages(library(TwoSampleMR)); library(jsonlite)\n' if engine == "real" else r_stub.STUB_R
    )
    script = (
        packages
        + f'output_dir <- "{tmp_path.as_posix()}"\n'
        + "set.seed(1)\n"
        + f'exposure_dat <- suppressWarnings(format_data(read.csv("{exposure.as_posix()}"), type="exposure", '
        + 'samplesize_col="samplesize"))\n'
        + f'outcome_dat <- suppressWarnings(format_data(read.csv("{outcome.as_posix()}"), type="outcome", '
        + f'samplesize_col="samplesize"{count_args}))\n'
        + ("outcome_dat$prevalence.outcome <- 0.06\n" if prevalence else "")
        + "dat <- suppressMessages(harmonise_data(exposure_dat, outcome_dat))\n"
        + "dat <- dat[dat$mr_keep == TRUE, ]\n"
        + _PRELUDE.format()
        + _DIRECTION_AND_OUTLIER_BLOCK.format(**effect_format_args(outcome_type, exposure_type))
        + 'write(toJSON(list(skipped=I(sensitivity_skipped)), auto_unbox=TRUE), file.path(output_dir, "skips.json"))\n'
    )
    script_file = tmp_path / "block.R"
    script_file.write_text(script, encoding="utf-8")
    result = subprocess.run(
        ["Rscript", "--vanilla", str(script_file)],
        capture_output=True, text=True, timeout=300, env=_r_subprocess_env(),
    )
    assert result.returncode == 0, result.stderr
    return json.loads((tmp_path / "skips.json").read_text())


def _steiger(tmp_path) -> MRAnalysisResult:
    result = MRAnalysisResult(exposure_id="e", outcome_id="o")
    _parse_steiger_csv(result, tmp_path)
    return result


@BOTH_ENGINES
def test_steiger_of_a_continuous_outcome_without_its_sample_size_names_the_missing_input(tmp_path, engine):
    skips = _run_block(tmp_path, engine, outcome_type="continuous", outcome_samplesize=False)
    result = _steiger(tmp_path)
    assert result.steiger_status == "not_computable"
    assert result.steiger_reason == "no instrument has samplesize.outcome"
    assert result.steiger_correct is None
    assert "steiger: not computable: no instrument has samplesize.outcome" in skips["skipped"]
    assert result.display["steiger"]["status"] == "not_computable"


def test_the_run_ledger_names_the_input_a_declined_steiger_test_lacked():
    pytest.importorskip("PyPDF2")  # the ledger also inspects the diagnostic plots, which need the PDF reader
    import evimed_runner
    result = MRAnalysisResult(exposure_id="e", outcome_id="o", steiger_status="not_computable",
                              steiger_reason="no instrument has samplesize.outcome")
    modules = evimed_runner._module_ledger([result], bidirectional=False)
    assert modules["steigerDirection"] == {
        "status": "degraded", "reason": "not computable: no instrument has samplesize.outcome",
    }


@BOTH_ENGINES
def test_steiger_of_a_continuous_outcome_with_both_sample_sizes_gives_a_verdict_and_its_r2(tmp_path, engine):
    _run_block(tmp_path, engine, outcome_type="continuous", outcome_samplesize=True)
    result = _steiger(tmp_path)
    assert result.steiger_status == "computed"
    assert result.steiger_reason == ""
    assert result.steiger_scale == "quantitative"
    assert result.steiger_correct is True
    assert result.steiger_pval is not None and result.steiger_r2_exposure > result.steiger_r2_outcome > 0
    shown = result.display["steiger"]
    assert shown["correct_causal_direction"] is True and shown["pval"] and shown["r2_exposure"]


@BOTH_ENGINES
def test_steiger_of_a_binary_outcome_is_computed_on_the_liability_scale_with_counts_and_prevalence(tmp_path, engine):
    _run_block(tmp_path, engine, outcome_type="binary", case_counts=True, prevalence=True)
    result = _steiger(tmp_path)
    assert result.steiger_status == "computed" and result.steiger_reason == ""
    assert result.steiger_scale == "liability"
    # Which trait explains more variance on the liability scale is the package's own numerics, not this
    # contract: a verdict and two positive variances are what the report prints.
    assert result.steiger_correct is not None and result.steiger_pval is not None
    assert result.steiger_r2_exposure > 0 and result.steiger_r2_outcome > 0


@BOTH_ENGINES
@pytest.mark.parametrize("case_counts, prevalence, named", [
    (False, False, ["ncase.outcome", "ncontrol.outcome", "prevalence.outcome"]),
    (True, False, ["prevalence.outcome"]),
])
def test_steiger_of_a_binary_outcome_without_what_the_liability_scale_needs_is_declined_with_the_reason(
        tmp_path, engine, case_counts, prevalence, named):
    skips = _run_block(tmp_path, engine, outcome_type="binary", case_counts=case_counts, prevalence=prevalence)
    result = _steiger(tmp_path)
    assert result.steiger_status == "not_computable" and result.steiger_correct is None
    assert result.steiger_pval is None and result.steiger_r2_exposure is None
    assert result.steiger_reason.startswith("the outcome is binary and its liability-scale r2 needs ")
    assert f"(missing: {', '.join(named)})" in result.steiger_reason
    assert f"steiger: not computable: {result.steiger_reason}" in skips["skipped"]


@BOTH_ENGINES
def test_steiger_names_a_missing_sample_size_beside_what_a_binary_outcome_lacks(tmp_path, engine):
    # With case and control counts the outcome has a sample size (their sum: format_data fills it), so with a
    # prevalence the liability-scale test is computed; the real package showed this on 2026-12-11.
    _run_block(tmp_path, engine, outcome_type="binary", outcome_samplesize=False, case_counts=True, prevalence=True)
    result = _steiger(tmp_path)
    assert result.steiger_status == "computed", result.steiger_reason
    assert result.steiger_scale == "liability"
    _run_block(tmp_path, engine, outcome_type="binary", outcome_samplesize=False)
    result = _steiger(tmp_path)
    assert result.steiger_status == "not_computable"
    assert result.steiger_reason.endswith("; no instrument has samplesize.outcome")
    assert "missing: ncase.outcome, ncontrol.outcome, prevalence.outcome" in result.steiger_reason


@pytest.mark.skipif(shutil.which("Rscript") is None, reason="Rscript is unavailable")
@settings(max_examples=40, deadline=None)
@example(outcome_type="binary", exposure_type="continuous", samplesize=True, counts=False, prevalence=False)
@given(
    outcome_type=st.sampled_from(["binary", "continuous", "unknown"]),
    exposure_type=st.sampled_from(["binary", "continuous", "unknown"]),
    samplesize=st.booleans(), counts=st.booleans(), prevalence=st.booleans(),
)
def test_F_MR_R_3_steiger_is_computed_exactly_when_every_input_its_scale_needs_is_in_the_dataset(
        outcome_type, exposure_type, samplesize, counts, prevalence):
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory() as directory:
        tmp_path = Path(directory)
        _run_block(tmp_path, "stand-in", outcome_type=outcome_type, exposure_type=exposure_type,
                   outcome_samplesize=samplesize, case_counts=counts, prevalence=prevalence)
        result = _steiger(tmp_path)
        # The scale is the dataset's own metadata (effect_type), never a default: a binary outcome needs its
        # counts and prevalence; a binary exposure is not described by the fixture and is declined whatever
        # the outcome offers, because no exposure counts exist in it.
        needs_liability_inputs = outcome_type == "binary" and not (counts and prevalence)
        exposure_declined = exposure_type == "binary"
        # A sample size is stated or is the sum of the case and control counts (format_data fills it).
        has_sample_size = samplesize or counts
        expected = has_sample_size and not needs_liability_inputs and not exposure_declined
        assert (result.steiger_status == "computed") is expected, result.steiger_reason
        if not has_sample_size:
            assert "samplesize.outcome" in result.steiger_reason
        if expected:
            assert result.steiger_scale == ("liability" if outcome_type == "binary" else "quantitative")
        else:
            assert result.steiger_reason and result.steiger_correct is None


def _presso(tmp_path) -> MRAnalysisResult:
    result = MRAnalysisResult(exposure_id="e", outcome_id="o")
    _parse_presso_csv(result, tmp_path)
    return result


@BOTH_ENGINES
def test_mr_presso_writes_the_outlier_corrected_estimate_and_the_variant_it_removed(tmp_path, engine):
    skips = _run_block(tmp_path, engine, outlier="one")
    assert not [skip for skip in skips["skipped"] if skip.startswith("mr_presso")], skips  # an R error is a skip
    result = _presso(tmp_path)
    correction = result.presso_correction
    assert correction is not None and correction.reason == ""
    assert correction.outlier_snps == ["rs6"]
    assert result.presso_n_outliers == 1
    assert correction.n_distributions == 1000
    assert correction.outlier_resolution == pytest.approx(N_VARIANTS / 1000)
    assert correction.beta == pytest.approx(0.3, abs=0.01)
    assert correction.se is not None and correction.pval is not None
    # The interval is on the t distribution MR-PRESSO's own p value uses: variants kept - 1 degrees of freedom.
    quantile = stats.t.ppf(0.975, N_VARIANTS - 1 - 1)
    assert correction.beta_ci_lower == pytest.approx(correction.beta - quantile * correction.se)
    assert correction.beta_ci_upper == pytest.approx(correction.beta + quantile * correction.se)
    assert correction.or_value == pytest.approx(math.exp(correction.beta))
    assert correction.ci_lower == pytest.approx(math.exp(correction.beta_ci_lower))
    assert correction.ci_upper == pytest.approx(math.exp(correction.beta_ci_upper))
    shown = result.display["mr_presso"]
    assert shown["outlier_snps"] == ["rs6"]
    assert shown["corrected_beta"] == f"{correction.beta:.3f}"
    assert shown["corrected_or_ci"] and shown["reason"] == ""


@BOTH_ENGINES
def test_mr_presso_says_why_there_is_no_corrected_estimate(tmp_path, engine):
    skips = _run_block(tmp_path, engine, outlier="none")
    assert not [skip for skip in skips["skipped"] if skip.startswith("mr_presso")], skips
    result = _presso(tmp_path)
    correction = result.presso_correction
    assert correction is not None
    assert correction.beta is None and correction.outlier_snps == []
    assert correction.reason.startswith("the global test (p = ")
    assert "MR-PRESSO tests single variants only after a significant global test" in correction.reason
    assert result.display["mr_presso"]["corrected_or"] is None


def test_mr_presso_says_why_a_significant_global_test_found_no_single_outlier(tmp_path):
    # Stand-in only: whether the package's simulation flags nothing on this boundary fixture is its own business.
    skips = _run_block(tmp_path, "stand-in", outlier="diffuse")
    assert not [skip for skip in skips["skipped"] if skip.startswith("mr_presso")], skips
    result = _presso(tmp_path)
    correction = result.presso_correction
    assert result.presso_global_pval is not None and result.presso_global_pval < 0.05
    assert correction is not None and correction.beta is None and correction.outlier_snps == []
    assert correction.reason == "no variant reached the Bonferroni-corrected outlier threshold of 0.05"
    assert result.presso_n_outliers == 0


def test_the_stand_in_returns_the_structure_the_package_documents(tmp_path):
    script = (
        r_stub.STUB_R + "set.seed(1)\n"
        "d <- data.frame(by = c(.1, .2, .31, .39, .5, .62), bx = c(.1, .2, .3, .4, .5, .6), sy = .05, sx = .01)\n"
        'r <- MRPRESSO::mr_presso(BetaOutcome="by", BetaExposure="bx", SdOutcome="sy", SdExposure="sx", data=d, '
        "OUTLIERtest=TRUE, DISTORTIONtest=TRUE, NbDistribution=1000, SignifThreshold=0.05)\n"
        'cat(names(r), sep="|"); cat("\\n"); cat(names(r[["Main MR results"]]), sep="|"); cat("\\n")\n'
        'cat(r[["Main MR results"]][["MR Analysis"]], sep="|"); cat("\\n")\n'
        'cat(names(r[["MR-PRESSO results"]]), sep="|"); cat("\\n")\n'
    )
    path = tmp_path / "shape.R"
    path.write_text(script, encoding="utf-8")
    out = subprocess.run(["Rscript", "--vanilla", str(path)], capture_output=True, text=True, timeout=60,
                         env=_r_subprocess_env())
    assert out.returncode == 0, out.stderr
    lines = out.stdout.strip().splitlines()
    assert lines[0] == "Main MR results|MR-PRESSO results"
    assert lines[1] == "MR Analysis|Causal Estimate|Sd|T-stat|P-value"
    assert lines[2] == "Raw|Outlier-corrected"
    assert lines[3] == "Global Test"  # the outlier and distortion tests exist only after a significant global test


def test_the_outlier_test_is_given_enough_draws_to_reach_its_threshold():
    # 64 variants with 1000 draws gave a Bonferroni resolution of 0.064, above
    # the 0.05 threshold, and MR-PRESSO warned "Outlier test unstable".
    block = _DIRECTION_AND_OUTLIER_BLOCK

    def draws(n: int) -> int:
        # The R expression, restated: enough draws for n / draws <= 0.05, never
        # costing more than the old 1000 draws at 150 variants.
        return max(1000, min(-(-n * 20 // 1), (150 ** 2 * 1000) // n ** 2))

    assert "ceiling(nrow(presso_dat) / presso_threshold)" in block
    assert "floor(150^2 * 1000 / nrow(presso_dat)^2)" in block
    assert "outlier_resolution = nrow(presso_dat) / presso_draws" in block
    assert draws(20) == 1000 and draws(64) == 1280 and draws(100) == 2000
    assert draws(120) == 1562 and 120 / draws(120) > 0.05  # resolution written, not hidden
    assert draws(300) == 1000
    # The outlier count is the set MR-PRESSO removed, never a string comparison
    # of its formatted p-values against 0.05 in the locale's collation.
    assert "Pvalue < 0.05" not in _DIRECTION_AND_OUTLIER_BLOCK


def test_a_mrpresso_file_from_before_the_correction_was_kept_still_parses(tmp_path):
    (tmp_path / "mrpresso.csv").write_text('"global_p","n_outliers"\n"<0.001",2\n', encoding="utf-8")
    result = MRAnalysisResult(exposure_id="e", outcome_id="o")
    _parse_presso_csv(result, tmp_path)
    assert result.presso_global_pval == 0.001 and result.presso_global_pval_relation == "<"
    assert result.presso_n_outliers == 2 and result.presso_correction is None
    assert result.display["mr_presso"]["global_pval"] == "<0.001"
