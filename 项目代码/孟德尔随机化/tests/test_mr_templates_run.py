"""The shipped R templates, executed, against base-R stand-ins for TwoSampleMR (``tests/r_stub.py``).

Round 2 of the 2026-12-10 audit. Each test names the finding it guards. The estimators
are the stand-ins' (published definitions); what is under test is the engine's own code
around them: the instrument floors, the interval and I2GX columns, harmonisation
bookkeeping, the Steiger gate, the Z-score block, the threshold fall-back and the
summary the Python side parses. Hypothesis generates the summary statistics; each example
is one Rscript, so R-executing properties use fewer examples than the pure-Python ones.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from hypothesis import HealthCheck, example, given, settings, strategies as st
from scipy import stats

import r_stub
from mr_agent.models import ColumnMapping, DataSource, DataSourceType
from mr_agent.tools import mr_executor as ex
from mr_agent.tools.ld_reference import clumping_panel
from r_scripts import templates

pytestmark = r_stub.requires_r
R_SETTINGS = dict(max_examples=25, deadline=None, suppress_health_check=[HealthCheck.function_scoped_fixture, HealthCheck.too_slow])
ALLELES = [("A", "G"), ("C", "T"), ("G", "A"), ("T", "C"), ("A", "C"), ("G", "T"), ("C", "A"), ("T", "G")]


def _summary_statistics(k, seed, *, effect=0.3, sx=0.004, sy=0.02):
    """Exposure effects of 0.05-0.25 at se 0.004 or less keep every instrument below p = 5e-8 (z >= 12)."""
    rng = np.random.default_rng(seed)
    bx = rng.uniform(0.05, 0.25, k) * rng.choice([-1, 1], k)
    sxs = np.full(k, sx)
    sys_ = np.full(k, sy)
    by = effect * bx + rng.normal(0, sys_)
    return bx, by, sxs, sys_


def _write(directory, name, snps, beta, se, alleles, eaf, extra=None):
    frame = pd.DataFrame({
        "SNP": snps, "beta": beta, "se": se,
        "effect_allele": [a for a, _ in alleles], "other_allele": [b for _, b in alleles],
        "eaf": eaf, "pval": 2 * stats.norm.sf(np.abs(np.asarray(beta) / np.asarray(se))),
    })
    for column, values in (extra or {}).items():
        frame[column] = values
    path = directory / name
    frame.to_csv(path, index=False)
    return path


def fresh(tmp_path):
    """A new directory per Hypothesis example: a function-scoped tmp_path is shared by all of them."""
    import tempfile
    return Path(tempfile.mkdtemp(dir=tmp_path))


def run_pair(tmp_path, bx, by, sx, sy, *, alleles=None, eaf=None, outcome_alleles=None, outcome_eaf=None,
             exposure_type="continuous", outcome_type="continuous", outcome_extra=None, exposure_extra=None,
             exposure_mapping=None, outcome_mapping=None, thresholds=(5e-8,)):
    """Both sides local, instruments declared preclumped: the template that runs without any LD call."""
    k = len(bx)
    snps = [f"rs{i}" for i in range(k)]
    alleles = alleles or [ALLELES[i % len(ALLELES)] for i in range(k)]
    eaf = eaf if eaf is not None else [0.3] * k
    inputs = tmp_path / "in"
    inputs.mkdir(parents=True, exist_ok=True)
    out = tmp_path / "out"
    out.mkdir(parents=True, exist_ok=True)
    exposure = _write(inputs, "e.csv", snps, bx, sx, alleles, eaf, exposure_extra)
    outcome = _write(inputs, "o.csv", snps, by, sy, outcome_alleles or alleles,
                     outcome_eaf if outcome_eaf is not None else eaf, outcome_extra)
    exposure_source = DataSource(
        source_type=DataSourceType.LOCAL_FILE, file_path=str(exposure), column_mapping=exposure_mapping or ColumnMapping(),
        instruments_preclumped=True, clumping_provenance="supplied", effect_type=exposure_type)
    outcome_source = DataSource(
        source_type=DataSourceType.LOCAL_FILE, file_path=str(outcome), column_mapping=outcome_mapping or ColumnMapping(), effect_type=outcome_type)
    script = ex._build_local_both_script(exposure_source, outcome_source, out, "", list(thresholds))
    completed = r_stub.run_template(script, tmp_path)
    return completed, out


def parsed(out):
    return ex._parse_results("e", "o", out)


def mr_rows(out):
    return pd.read_csv(out / "mr_results.csv")


# ------------------------------------------------------------------------ MR2-2

_DF_BY_METHOD = {"MR Egger": lambda n: n - 2, "Simple mode": lambda n: n - 1, "Weighted mode": lambda n: n - 1}


def _oracle_interval(method, nsnp, b, se):
    df = _DF_BY_METHOD.get(method, lambda n: None)(nsnp)
    q = stats.t.ppf(0.975, df) if df is not None else stats.norm.ppf(0.975)
    p = 2 * (stats.t.sf(abs(b / se), df) if df is not None else stats.norm.sf(abs(b / se)))
    return b - q * se, b + q * se, p


@settings(**R_SETTINGS)
@given(rows=st.lists(st.tuples(
    st.sampled_from(["Inverse variance weighted", "MR Egger", "Weighted median", "Simple mode", "Weighted mode", "Wald ratio"]),
    st.integers(3, 80), st.floats(-2, 2, allow_nan=False), st.floats(0.01, 1.0)), min_size=1, max_size=10))
@example(rows=[("MR Egger", 3, 0.6, 0.2)])   # p = 0.205, t interval -1.94 to 3.14; 1.96 gave 0.21 to 0.99
@example(rows=[("Weighted mode", 4, 0.6, 0.2)])
def test_MR2_2_every_interval_is_on_the_distribution_of_its_own_p_value(tmp_path, rows):
    tmp_path = fresh(tmp_path)
    frame = pd.DataFrame(rows, columns=["method", "nsnp", "b", "se"])
    frame.loc[frame.method == "Wald ratio", "nsnp"] = 1
    frame.to_csv(tmp_path / "in.csv", index=False)
    code = (templates._INTERVAL_BLOCK.format()
            + f'res <- read.csv("{tmp_path / "in.csv"}", stringsAsFactors=FALSE)\nres <- add_intervals(res)\n'
              f'write.csv(res, "{tmp_path / "out.csv"}", row.names=FALSE)\n')
    import subprocess
    done = subprocess.run(["Rscript", "--vanilla", "-e", code], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    result = pd.read_csv(tmp_path / "out.csv")
    for row in result.itertuples():
        lo, up, p = _oracle_interval(row.method, int(row.nsnp), row.b, row.se)
        assert row.lo_ci == pytest.approx(lo, rel=1e-9, abs=1e-12) and row.up_ci == pytest.approx(up, rel=1e-9, abs=1e-12)
        if abs(p - 0.05) > 1e-9:
            assert ((row.lo_ci > 0 or row.up_ci < 0)) == (p < 0.05), (row, p)   # the interval and the p value agree


@settings(**R_SETTINGS)
@given(k=st.integers(3, 12), seed=st.integers(0, 10_000))
def test_MR2_2_the_written_table_has_an_interval_on_every_row_and_it_agrees_with_p(tmp_path, k, seed):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed)
    completed, out = run_pair(tmp_path, bx, by, sx, sy)
    assert completed.returncode == 0, completed.stderr
    result = parsed(out)
    assert result.mr_results
    for row in result.mr_results:
        assert row.beta_ci_lower is not None and row.beta_ci_upper is not None and row.ci_distribution in {"z", "t"}
        assert row.beta_ci_lower <= row.beta <= row.beta_ci_upper
        if abs(row.pval - 0.05) > 1e-9:
            assert (row.beta_ci_lower > 0 or row.beta_ci_upper < 0) == (row.pval < 0.05), row


# ------------------------------------------------------------------------ MR2-3

@settings(max_examples=200, deadline=None)
@given(label=st.one_of(st.sampled_from([
    "European", "East Asian", "south asian", "EAS", "African American or Afro-Caribbean",
    "Hispanic or Latin American", "Mixed", "NR", "", None]), st.text(max_size=40)))
@example(label="East Asian")     # BBJ exposure: was clumped on the European panel
def test_MR2_3_clumping_uses_the_panel_of_the_exposure_ancestry_in_every_template(label):
    from mr_agent.tools.ld_reference import _CATEGORIES
    choice = clumping_panel(label)
    assert choice["panel"] in {"EUR", "EAS", "SAS", "AFR", "AMR"}
    known = isinstance(label, str) and " ".join(label.casefold().split()) in _CATEGORIES
    assert (choice["status"] == "matched") is known
    if not known:
        assert choice["panel"] == "EUR" and choice["status"] == "unmatched_ancestry"
    standard = ex._build_standard_script("a", "b", Path("/tmp/o"), "", [5e-8, 5e-6], "binary", "unknown", label)
    assert f'pop = "{choice["panel"]}"' in standard
    assert f'reference_status="{choice["status"]}"' in standard
    local_outcome = ex._build_local_outcome_script(
        DataSource(gwas_id="a", trait_name="a", population=label),
        DataSource(source_type=DataSourceType.LOCAL_FILE, file_path="/tmp/o.csv", column_mapping=ColumnMapping()),
        Path("/tmp/o"), "", [5e-8])
    assert f'pop = "{choice["panel"]}"' in local_outcome
    local_exposure = ex._build_local_exposure_script(
        DataSource(source_type=DataSourceType.LOCAL_FILE, file_path="/tmp/e.csv", column_mapping=ColumnMapping(), population=label),
        DataSource(gwas_id="b", trait_name="b"), Path("/tmp/o"), "", [5e-8])
    assert f'pop="{choice["panel"]}"' in local_exposure


@settings(max_examples=25, deadline=None)
@given(label=st.text(alphabet=st.characters(exclude_categories=()), max_size=40))
@example(label="x\x00y")                 # CI, 2026-12-11: R has no NUL in a string
def test_MR2_3_a_population_label_cannot_break_out_of_the_generated_script(label):
    import subprocess
    import tempfile
    script = ex._build_standard_script("a", "b", Path("/tmp/o"), "", [5e-8], "unknown", "unknown", label)
    with tempfile.NamedTemporaryFile("w", suffix=".R", delete=False, encoding="utf-8") as handle:
        handle.write(script)
    done = subprocess.run(["Rscript", "--vanilla", "-e", f'invisible(parse(file="{handle.name}"))'], capture_output=True, text=True)
    Path(handle.name).unlink()
    assert done.returncode == 0, done.stderr


def _r_code_points(literal_bodies):
    """What R holds for each double-quoted literal body, as code points: one Rscript for the whole list."""
    import subprocess
    import tempfile
    script = "".join(f'cat(paste(utf8ToInt("{body}"), collapse=","), "\\n", sep="")\n' for body in literal_bodies)
    with tempfile.NamedTemporaryFile("w", suffix=".R", delete=False, encoding="ascii") as handle:
        handle.write(script)
    done = subprocess.run(["Rscript", "--vanilla", handle.name], capture_output=True, text=True)
    Path(handle.name).unlink()
    assert done.returncode == 0, done.stderr
    return [[int(point) for point in line.split(",") if point] for line in done.stdout.split("\n")[:len(literal_bodies)]]


ANY_TEXT = st.text(alphabet=st.characters(exclude_categories=()), max_size=30)


@settings(max_examples=20, deadline=None)
@given(texts=st.lists(ANY_TEXT, min_size=1, max_size=25))
@example(texts=["x\x00y"])               # CI, 2026-12-11: "nul character not allowed" - the whole script unparseable
@example(texts=["a\ud800b", "\U0001f600", 'q"\\n', "\n\r\t\x7f\x80", ""])
def test_MR2_3_an_r_string_body_holds_every_text_and_only_that_text(texts):
    """Every Python string becomes an R literal that parses and holds the same characters, with the two kinds R
    cannot hold - NUL and a lone surrogate - as U+FFFD. Nothing a label carries ends the literal or adds code."""
    expected = [[0xFFFD if point == 0 or 0xD800 <= point <= 0xDFFF else point for point in map(ord, text)] for text in texts]
    bodies = [ex.r_string_body(text) for text in texts]
    assert all(body.isascii() and "\n" not in body for body in bodies)
    assert _r_code_points(bodies) == expected


# The model refuses a note with a lone surrogate before any script exists, so this text has none; the literal's own
# property above covers them.
@settings(max_examples=15, deadline=None)
@given(note=st.text(max_size=30).filter(lambda text: text.strip()))
@example(note="snapshot\x00; system('id')")
def test_MR2_3_a_clumping_provenance_note_cannot_break_out_of_the_generated_script(note):
    import subprocess
    import tempfile
    block = ex._build_local_clumping(DataSource(
        source_type=DataSourceType.LOCAL_FILE, file_path="/tmp/e.csv", instruments_preclumped=True, clumping_provenance=note))
    with tempfile.NamedTemporaryFile("w", suffix=".R", delete=False, encoding="utf-8") as handle:
        handle.write(block)
    done = subprocess.run(["Rscript", "--vanilla", "-e", f'invisible(parse(file="{handle.name}"))'], capture_output=True, text=True)
    Path(handle.name).unlink()
    assert done.returncode == 0, done.stderr


def _standard_script_with_stubs(tmp_path, exposure_frames, outcome_csv, *, outcome_type="continuous", exposure_type="continuous",
                                thresholds=(5e-8, 5e-6), population="East Asian"):
    """The standard OpenGWAS template with ``extract_instruments`` answering from the given tables."""
    out = tmp_path / "out"
    out.mkdir(parents=True, exist_ok=True)
    script = ex._build_standard_script("exp-id", "out-id", out, "", list(thresholds), outcome_type, exposure_type, population)
    frames = ", ".join(
        f'format_data(read.csv("{path}", stringsAsFactors=FALSE), type="exposure", snp_col="SNP", beta_col="beta", se_col="se", '
        'effect_allele_col="effect_allele", other_allele_col="other_allele", eaf_col="eaf", pval_col="pval")'
        for path in exposure_frames)
    setup = (
        f'.frames <- list({frames})\n.calls <- 0L\n.thresholds_asked <- c()\n.clump_args <- list()\n'
        'extract_instruments <- function(outcomes, p1, clump = TRUE, ...) {\n'
        '  .calls <<- .calls + 1L; .thresholds_asked <<- c(.thresholds_asked, p1)\n'
        '  if (clump) stop("clump = TRUE would clump on the European panel")\n'
        '  .frames[[min(.calls, length(.frames))]] }\n'
        'clump_data <- function(dat, ...) { .clump_args <<- list(...); dat }\n'
        f'extract_outcome_data <- function(snps, outcomes) format_data(read.csv("{outcome_csv}", stringsAsFactors=FALSE), '
        'type="outcome", snp_col="SNP", beta_col="beta", se_col="se", effect_allele_col="effect_allele", '
        'other_allele_col="other_allele", eaf_col="eaf", pval_col="pval")\n')
    return script, setup, out


def test_MR2_3_the_opengwas_instruments_are_extracted_unclumped_and_clumped_with_the_exposure_population(tmp_path):
    bx, by, sx, sy = _summary_statistics(6, 7)
    snps = [f"rs{i}" for i in range(6)]
    alleles = [ALLELES[i] for i in range(6)]
    exposure = _write(tmp_path, "e.csv", snps, bx, sx, alleles, [0.3] * 6)
    outcome = _write(tmp_path, "o.csv", snps, by, sy, alleles, [0.3] * 6)
    script, setup, out = _standard_script_with_stubs(tmp_path, [exposure], outcome)
    done = r_stub.run_template(script, tmp_path, setup=setup)
    assert done.returncode == 0, done.stdout + done.stderr
    record = json.loads((out / "instrument-selection.json").read_text())
    assert record["reference"] == "EAS" and record["reference_status"] == "matched"
    assert record["exposure_population"] == "East Asian"
    assert ex.read_error_file(out) == {}


# ------------------------------------------------------------------------ MR2-4 / MR2-11

@settings(**R_SETTINGS)
@given(k=st.integers(1, 9), seed=st.integers(0, 10_000))
@example(k=1, seed=1)   # one instrument: Wald ratio
@example(k=2, seed=2)   # two instruments: IVW and the two Wald ratios
def test_MR2_4_the_methods_an_instrument_count_supports_run_and_the_rest_are_declined_by_name(tmp_path, k, seed):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed)
    completed, out = run_pair(tmp_path, bx, by, sx, sy)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    result = parsed(out)
    methods = {row.method for row in result.mr_results}
    if k == 1:
        assert methods == {"Wald ratio"}
    elif k == 2:
        assert methods == {"Inverse variance weighted"} | {f"Wald ratio (rs{i})" for i in range(2)}
    else:
        assert methods == {"Inverse variance weighted", "MR Egger", "Weighted median", "Simple mode", "Weighted mode"}
    assert result.analysis_status == "completed" and result.n_instruments == k
    declined = {item.split(":")[0] for item in result.skipped_analyses if "needs at least" in item}
    assert declined == {name for name, minimum in templates.METHOD_MINIMUM_INSTRUMENTS.items() if minimum > k}
    for item in result.skipped_analyses:
        if "needs at least" in item:
            minimum = templates.METHOD_MINIMUM_INSTRUMENTS[item.split(":")[0]]
            assert item.endswith(f"needs at least {minimum} instruments, have {k}")
    assert (out / "heterogeneity.csv").exists() == (k >= 2)
    assert (out / "pleiotropy.csv").exists() == (k >= 3)
    # MR2-11: the F statistics describe exactly the analysed instruments
    assert result.instrument_strength["n"] == result.n_instruments == k
    assert result.f_statistic_mean == pytest.approx(result.instrument_strength["mean"])


def test_MR2_4_the_primary_estimate_of_one_or_two_instruments_is_what_the_report_names():
    from mr_agent.models import MRResult, find_ivw
    wald = MRResult(method="Wald ratio", nsnp=1, beta=0.3, se=0.1, pval=0.003)
    per_snp = MRResult(method="Wald ratio (rs1)", nsnp=1, beta=0.3, se=0.1, pval=0.003)
    ivw = MRResult(method="Inverse variance weighted", nsnp=2, beta=0.3, se=0.1, pval=0.003)
    egger = MRResult(method="MR Egger", nsnp=3, beta=0.9, se=0.1, pval=0.003)
    assert find_ivw([wald]) is wald
    assert find_ivw([ivw, per_snp]) is ivw
    assert find_ivw([egger]) is None   # MR-Egger is never written up as "the IVW estimate"


@settings(**R_SETTINGS)
@given(k=st.integers(4, 10), dropped=st.integers(0, 3), seed=st.integers(0, 10_000))
def test_MR2_11_the_mean_f_statistic_and_the_instrument_count_describe_the_same_set(tmp_path, k, dropped, seed):
    tmp_path = fresh(tmp_path)
    """Instruments that do not survive harmonisation (a different allele pair in the outcome) leave both."""
    bx, by, sx, sy = _summary_statistics(k, seed)
    alleles = [ALLELES[i % len(ALLELES)] for i in range(k)]
    outcome_alleles = list(alleles)
    for i in range(min(dropped, k - 3)):
        outcome_alleles[i] = ("A", "A")   # alleles that match neither orientation: not harmonisable
    completed, out = run_pair(tmp_path, bx, by, sx, sy, alleles=alleles, outcome_alleles=outcome_alleles)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    result = parsed(out)
    kept = k - min(dropped, k - 3)
    assert result.n_instruments == kept == result.instrument_strength["n"]
    expected = float(np.mean((bx[min(dropped, k - 3):] / sx[min(dropped, k - 3):]) ** 2))
    assert result.f_statistic_mean == pytest.approx(expected, rel=1e-9)
    harmonisation = result.harmonisation
    assert harmonisation["exposure_instruments"] == k          # nothing disappears without being counted
    assert harmonisation["retained"] + harmonisation["dropped_palindromic_ambiguous"] + harmonisation["dropped_other"] \
        == harmonisation["harmonised_pairs"] == k - harmonisation["unavailable_in_outcome"]


# ------------------------------------------------------------------------ MR2-5 (I2GX)

def _isq_oracle(beta_exposure, se_exposure):
    b, s = np.abs(beta_exposure), np.asarray(se_exposure)
    w = 1 / s ** 2
    centre = np.sum(b * w) / np.sum(w)
    q = np.sum(w * (b - centre) ** 2)
    return max(0.0, (q - (len(b) - 1)) / q)


@settings(**R_SETTINGS)
@given(k=st.integers(3, 15), seed=st.integers(0, 10_000), noise=st.floats(0.002, 0.008))
@example(k=10, seed=3, noise=0.008)
def test_MR2_5_i2gx_is_recorded_whenever_an_egger_row_is_and_equals_its_definition(tmp_path, k, seed, noise):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed, sx=noise)
    completed, out = run_pair(tmp_path, bx, by, sx, sy)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    result = parsed(out)
    assert any(row.method == "MR Egger" for row in result.mr_results)
    assert result.i2_gx is not None
    assert result.i2_gx == pytest.approx(_isq_oracle(bx, sx), abs=1e-9)
    assert 0.0 <= result.i2_gx <= 1.0


def test_MR2_5_no_i2gx_without_an_egger_row(tmp_path):
    bx, by, sx, sy = _summary_statistics(2, 5)
    completed, out = run_pair(tmp_path, bx, by, sx, sy)
    result = parsed(out)
    assert not any(row.method == "MR Egger" for row in result.mr_results) and result.i2_gx is None


# ------------------------------------------------------------------------ MR2-6 / E2-11 (the Z block, executed)

def _z_block_outcome(tmp_path, columns, mapping_kwargs, z_col="Zscore"):
    frame = pd.DataFrame(columns)
    frame.to_csv(tmp_path / "raw.csv", index=False)
    mapping = ColumnMapping(z_score_column=z_col, **mapping_kwargs)
    block = ex._build_zscore_block(mapping)
    code = (templates._ERROR_HANDLING_BLOCK.format()
            + f'output_dir <- "{tmp_path}"\nraw_exp <- read.csv("{tmp_path / "raw.csv"}", stringsAsFactors=FALSE)\n'
            + "toJSON <- function(x, auto_unbox=TRUE) paste0('{\"code\":\"', x$code, '\",\"error\":\"', x$error, '\"}')\n"
            + block + f'write.csv(raw_exp, "{tmp_path / "derived.csv"}", row.names=FALSE)\n')
    import subprocess
    return subprocess.run(["Rscript", "--vanilla", "-e", code], capture_output=True, text=True)


@settings(**R_SETTINGS)
@given(has_se=st.booleans(), has_n=st.booleans(), has_eaf=st.booleans(), seed=st.integers(0, 1000))
@example(has_se=False, has_n=True, has_eaf=False, seed=1)   # the eQTLGen file: Zscore and NrSamples, no se, no frequency
def test_MR2_6_a_file_with_z_and_no_beta_either_gets_beta_and_se_or_ends_with_a_named_code(tmp_path, has_se, has_n, has_eaf, seed):
    tmp_path = fresh(tmp_path)
    rng = np.random.default_rng(seed)
    n = 6
    columns = {"SNP": [f"rs{i}" for i in range(n)], "Zscore": rng.normal(0, 4, n).round(3)}
    mapping = {"beta": "beta", "se": "se", "eaf": "eaf" if has_eaf else "", "samplesize": "N" if has_n else None}
    if has_se:
        columns["se"] = rng.uniform(0.01, 0.05, n).round(4)
    if has_n:
        columns["N"] = rng.integers(10_000, 30_000, n)
    if has_eaf:
        columns["eaf"] = rng.uniform(0.1, 0.9, n).round(3)
    done = _z_block_outcome(tmp_path, columns, mapping)
    derivable = has_se or (has_n and has_eaf)
    if derivable:
        assert done.returncode == 0, done.stderr
        derived = pd.read_csv(tmp_path / "derived.csv")
        assert {"beta", "se"} <= set(derived.columns)
        z = columns["Zscore"]
        if has_se:
            assert derived.beta.to_numpy() == pytest.approx(z * columns["se"])
        else:
            af, nn = columns["eaf"], columns["N"]
            denom = np.sqrt(2 * af * (1 - af) * (nn + z ** 2))
            assert derived.beta.to_numpy() == pytest.approx(z / denom)
            assert derived.se.to_numpy() == pytest.approx(1 / denom)
    else:
        assert done.returncode == 3
        assert json.loads((tmp_path / "mr_error.json").read_text())["code"] == "mr_input_effect_underivable"
        assert not (tmp_path / "derived.csv").exists()


def test_MR2_6_the_run_reports_the_underivable_effect_not_insufficient_instruments(tmp_path):
    """The whole template on an eQTLGen-shaped exposure: no beta, no se, no frequency."""
    k = 6
    snps = [f"rs{i}" for i in range(k)]
    inputs = tmp_path / "in"
    inputs.mkdir()
    exposure = pd.DataFrame({"SNP": snps, "effect_allele": [a for a, _ in ALLELES[:k]], "other_allele": [b for _, b in ALLELES[:k]],
                             "pval": [1e-12] * k, "Zscore": [7.0, -6.5, 8.0, 7.2, -6.1, 9.0], "NrSamples": [30000] * k})
    exposure.to_csv(inputs / "e.csv", index=False)
    bx, by, sx, sy = _summary_statistics(k, 3)
    _write(inputs, "o.csv", snps, by, sy, ALLELES[:k], [0.3] * k)
    mapping = ColumnMapping(beta="beta", se="se", eaf="", pval="pval", z_score_column="Zscore", samplesize="NrSamples")
    exposure_source = DataSource(source_type=DataSourceType.LOCAL_FILE, file_path=str(inputs / "e.csv"), column_mapping=mapping,
                                 instruments_preclumped=True, clumping_provenance="supplied")
    outcome_source = DataSource(source_type=DataSourceType.LOCAL_FILE, file_path=str(inputs / "o.csv"), column_mapping=ColumnMapping())
    out = tmp_path / "out"
    out.mkdir()
    done = r_stub.run_template(ex._build_local_both_script(exposure_source, outcome_source, out, "", [5e-8]), tmp_path)
    assert done.returncode == 3
    assert json.loads((out / "mr_error.json").read_text())["code"] == "mr_input_effect_underivable"
    assert "mr_input_effect_underivable" in ex.ANALYSIS_ERROR_CODES


def test_E2_11_derived_columns_exist_when_format_data_reads_the_table(tmp_path):
    """Z and LOG10P derivations run before format_data, so the derived columns are in what it reads."""
    k = 6
    snps = [f"rs{i}" for i in range(k)]
    inputs = tmp_path / "in"
    inputs.mkdir()
    z = np.array([7.0, -6.5, 8.0, 7.2, -6.1, 9.0])
    exposure = pd.DataFrame({"SNP": snps, "effect_allele": [a for a, _ in ALLELES[:k]], "other_allele": [b for _, b in ALLELES[:k]],
                             "eaf": [0.3] * k, "N": [30000] * k, "Zscore": z, "LOG10P": [12.0] * k})
    exposure.to_csv(inputs / "e.csv", index=False)
    _bx, by, _sx, sy = _summary_statistics(k, 3)
    _write(inputs, "o.csv", snps, by, sy, ALLELES[:k], [0.3] * k)
    mapping = ColumnMapping(beta="beta", se="se", pval="pval", z_score_column="Zscore", log10p="LOG10P", samplesize="N")
    exposure_source = DataSource(source_type=DataSourceType.LOCAL_FILE, file_path=str(inputs / "e.csv"), column_mapping=mapping,
                                 instruments_preclumped=True, clumping_provenance="supplied")
    outcome_source = DataSource(source_type=DataSourceType.LOCAL_FILE, file_path=str(inputs / "o.csv"), column_mapping=ColumnMapping())
    out = tmp_path / "out"
    out.mkdir()
    # the stub's format_data records the columns it was given
    stub_script = ex._build_local_both_script(exposure_source, outcome_source, out, "", [5e-8])
    stubbed = r_stub.STUB_R.replace(
        "columns_seen_by_format_data[[type]] <<- names(dat)",
        'columns_seen_by_format_data[[type]] <<- names(dat); writeLines(paste(names(dat), collapse=","), file.path(output_dir, paste0("format_data_", type, ".cols")))')
    (tmp_path / "run.R").write_text(stub_script.replace(r_stub.LIBRARY_LINES, stubbed, 1), encoding="utf-8")
    import subprocess
    done = subprocess.run(["Rscript", "--vanilla", str(tmp_path / "run.R")], capture_output=True, text=True, cwd=str(tmp_path))
    assert done.returncode == 0, done.stdout + done.stderr
    columns = (out / "format_data_exposure.cols").read_text().strip().split(",")
    assert "beta" in columns and "se" in columns and "pval" in columns


# ------------------------------------------------------------------------ MR2-8 (the Steiger gate, executed)

def _steiger(out):
    return pd.read_csv(out / "steiger.csv", keep_default_na=False).iloc[0]


@pytest.mark.parametrize("extra,computed", [
    (None, False),
    ({"ncase": 60000, "ncontrol": 120000}, False),
    ({"ncase": 60000, "ncontrol": 120000, "prevalence": 0.06}, True),
])
def test_MR2_8_a_binary_outcome_is_tested_on_the_liability_scale_or_the_test_is_declined(tmp_path, extra, computed):
    bx, by, sx, sy = _summary_statistics(6, 11)
    columns = {name: [value] * 6 for name, value in (extra or {}).items()}
    columns["samplesize"] = [180000] * 6
    completed, out = run_pair(tmp_path, bx, by, sx, sy, outcome_type="binary", outcome_extra=columns,
                              exposure_extra={"samplesize": [30000] * 6},
                              exposure_mapping=ColumnMapping(samplesize="samplesize"),
                              outcome_mapping=ColumnMapping(samplesize="samplesize"))
    assert completed.returncode == 0, completed.stdout + completed.stderr
    row = _steiger(out)
    if computed:
        assert row["status"] == "computed" and row["scale"] == "liability"
    else:
        assert row["status"] == "not_computable" and row["scale"] == "quantitative"
        assert "prevalence.outcome" in row["reason"] and "liability" in row["reason"]
    result = parsed(out)
    assert (result.steiger_status == "computed") is computed
    assert (result.steiger_correct is not None) is computed


def test_MR2_8_a_continuous_pair_keeps_the_quantitative_approximation(tmp_path):
    bx, by, sx, sy = _summary_statistics(6, 12)
    completed, out = run_pair(
        tmp_path, bx, by, sx, sy, outcome_extra={"samplesize": [50000] * 6}, exposure_extra={"samplesize": [30000] * 6},
        exposure_mapping=ColumnMapping(samplesize="samplesize"), outcome_mapping=ColumnMapping(samplesize="samplesize"))
    assert completed.returncode == 0, completed.stdout + completed.stderr
    assert _steiger(out)["scale"] == "quantitative"


# ------------------------------------------------------------------------ W3-1 / E2-10 (effect scale)

@settings(**R_SETTINGS)
@given(outcome_type=st.sampled_from(["binary", "continuous", "unknown"]), k=st.integers(3, 8), seed=st.integers(0, 1000))
@example(outcome_type="continuous", k=6, seed=1)   # BMI <- CHD: a continuous outcome was written as an odds ratio
def test_W3_1_an_odds_ratio_exists_only_for_a_binary_outcome(tmp_path, outcome_type, k, seed):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed)
    completed, out = run_pair(tmp_path, bx, by, sx, sy, outcome_type=outcome_type)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    table = mr_rows(out)
    assert ("or" in table.columns) is (outcome_type == "binary")
    result = parsed(out)
    result.outcome_effect_type = outcome_type
    ex._drop_ratio_scale(result)
    for row in result.mr_results:
        assert (row.or_value is not None) is (outcome_type == "binary")
        if outcome_type == "binary":
            assert row.or_value == pytest.approx(math.exp(row.beta))
            assert row.ci_lower == pytest.approx(math.exp(row.beta_ci_lower)) and row.ci_upper == pytest.approx(math.exp(row.beta_ci_upper))
            assert row.display["beta_ci"] is None and row.display["or_ci"] is not None
        else:
            assert row.display["or_ci"] is None and row.display["beta_ci"] is not None


@pytest.mark.parametrize("types,axis", [(["binary", "binary"], "Odds Ratio"), (["binary", "continuous"], "Beta"), ([], "Beta")])
def test_W3_1_the_summary_forest_axis_is_a_ratio_only_when_every_outcome_is_binary(types, axis):
    assert axis in templates.forest_format_args(types)["forest_label"]


# ------------------------------------------------------------------------ W3-2 (the relaxed threshold)

@settings(**R_SETTINGS)
@given(first=st.integers(0, 12), second=st.integers(0, 12), seed=st.integers(0, 1000))
@example(first=2, second=6, seed=1)
def test_W3_2_the_threshold_that_selected_the_instruments_is_recorded_and_flagged_when_relaxed(tmp_path, first, second, seed):
    tmp_path = fresh(tmp_path)
    """Three instruments are wanted; the first tier that gives them wins, otherwise the strictest non-empty selection stays."""
    sizes = [first, second]
    k_max = max(sizes) or 1
    bx, by, sx, sy = _summary_statistics(max(k_max, 3), seed)
    snps = [f"rs{i}" for i in range(len(bx))]
    alleles = [ALLELES[i % len(ALLELES)] for i in range(len(bx))]
    outcome = _write(tmp_path, "o.csv", snps, by, sy, alleles, [0.3] * len(bx))
    frames = []
    for index, size in enumerate(sizes):
        if size:
            frames.append(_write(tmp_path, f"e{index}.csv", snps[:size], bx[:size], sx[:size], alleles[:size], [0.3] * size))
        else:
            frames.append(_write(tmp_path, f"e{index}.csv", [], [], [], [], []))
    # an empty tier is an empty selection
    script, setup, out = _standard_script_with_stubs(tmp_path, frames, outcome, thresholds=(5e-8, 5e-6))
    done = r_stub.run_template(script, tmp_path, setup=setup)
    if first == 0 and second == 0:
        assert done.returncode == 3
        assert json.loads((out / "mr_error.json").read_text())["code"] == "no_instruments"
        return
    assert done.returncode == 0, done.stdout + done.stderr
    summary = json.loads((out / "mr_summary.json").read_text())
    chosen_second = (first < 3 and second >= 3)
    expected_threshold = 5e-6 if chosen_second else (5e-8 if first else 5e-6)
    assert summary["pval_threshold"] == pytest.approx(expected_threshold)
    assert summary["pval_threshold_relaxed"] is (expected_threshold > 5e-8)
    assert summary["n_instruments"] == (second if chosen_second else (first if first else second))
    result = parsed(out)
    assert result.instrument_threshold_relaxed is summary["pval_threshold_relaxed"]


def test_W3_2_the_last_threshold_tier_is_not_laxer_than_5e_6():
    assert ex.DEFAULT_PVAL_THRESHOLDS == [5e-8, 5e-6]


# ------------------------------------------------------------------------ estimator properties (the oracles)

def _ivw_oracle(bx, by, sy):
    w = 1 / np.asarray(sy) ** 2
    return float(np.sum(w * bx * by) / np.sum(w * bx * bx))


@settings(**R_SETTINGS)
@given(k=st.integers(2, 12), seed=st.integers(0, 10_000), effect=st.floats(-1, 1, allow_nan=False))
def test_IVW_equals_the_weighted_regression_through_the_origin(tmp_path, k, seed, effect):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed, effect=effect)
    completed, out = run_pair(tmp_path, bx, by, sx, sy)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    ivw = next(row for row in parsed(out).mr_results if row.method == "Inverse variance weighted")
    assert ivw.beta == pytest.approx(_ivw_oracle(bx, by, sy), rel=1e-9, abs=1e-12)


@settings(**R_SETTINGS)
@given(k=st.integers(4, 12), seed=st.integers(0, 10_000), data=st.data())
def test_the_estimate_is_unchanged_by_flipping_the_effect_allele_of_any_snp_in_both_datasets(tmp_path, k, seed, data):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed)
    alleles = [ALLELES[i % len(ALLELES)] for i in range(k)]
    eaf = [0.3] * k
    flip = data.draw(st.lists(st.booleans(), min_size=k, max_size=k))
    fbx = np.where(flip, -bx, bx)
    fby = np.where(flip, -by, by)
    falleles = [(b, a) if f else (a, b) for (a, b), f in zip(alleles, flip)]
    feaf = [1 - e if f else e for e, f in zip(eaf, flip)]
    one = tmp_path / "a"
    two = tmp_path / "b"
    done_a, out_a = run_pair(one, bx, by, sx, sy, alleles=alleles, eaf=eaf)
    done_b, out_b = run_pair(two, fbx, fby, sx, sy, alleles=falleles, eaf=feaf)
    # the outcome alone reported on the other allele: harmonisation must flip it back
    done_c, out_c = run_pair(tmp_path / "c", bx, fby, sx, sy, alleles=alleles, eaf=eaf,
                             outcome_alleles=falleles, outcome_eaf=feaf)
    assert done_a.returncode == done_b.returncode == done_c.returncode == 0
    a = {row.method: row for row in parsed(out_a).mr_results}
    b = {row.method: row for row in parsed(out_b).mr_results}
    c = {row.method: row for row in parsed(out_c).mr_results}
    assert a.keys() == b.keys() == c.keys()
    for method in a:
        for other in (b, c):
            assert other[method].beta == pytest.approx(a[method].beta, rel=1e-9, abs=1e-12), method
            assert other[method].se == pytest.approx(a[method].se, rel=1e-9, abs=1e-12), method


@settings(**R_SETTINGS)
@given(k=st.integers(3, 10), seed=st.integers(0, 10_000), c=st.floats(0.1, 20), d=st.floats(0.1, 20))
def test_rescaling_the_exposure_and_outcome_units_scales_the_estimate_as_the_algebra_says(tmp_path, k, seed, c, d):
    tmp_path = fresh(tmp_path)
    """beta_exposure * c and beta_outcome * d (with their standard errors) give an estimate of b * d / c."""
    bx, by, sx, sy = _summary_statistics(k, seed)
    base_done, base = run_pair(tmp_path / "a", bx, by, sx, sy)
    scaled_done, scaled = run_pair(tmp_path / "b", bx * c, by * d, sx * c, sy * d)
    assert base_done.returncode == scaled_done.returncode == 0
    a = {row.method: row for row in parsed(base).mr_results}
    b = {row.method: row for row in parsed(scaled).mr_results}
    for method in ("Inverse variance weighted", "MR Egger", "Weighted median"):
        assert b[method].beta == pytest.approx(a[method].beta * d / c, rel=1e-7)


@settings(**R_SETTINGS)
@given(k=st.integers(3, 10), seed=st.integers(0, 10_000), scale=st.floats(1.01, 6))
def test_the_interval_contains_the_estimate_and_widens_when_every_standard_error_grows(tmp_path, k, seed, scale):
    tmp_path = fresh(tmp_path)
    bx, by, sx, sy = _summary_statistics(k, seed)
    done_a, out_a = run_pair(tmp_path / "a", bx, by, sx, sy, thresholds=(1.0,))
    done_b, out_b = run_pair(tmp_path / "b", bx, by, sx * scale, sy * scale, thresholds=(1.0,))
    assert done_a.returncode == done_b.returncode == 0
    a = {row.method: row for row in parsed(out_a).mr_results}
    b = {row.method: row for row in parsed(out_b).mr_results}
    for method, row in a.items():
        assert row.beta_ci_lower <= row.beta <= row.beta_ci_upper
        assert (b[method].beta_ci_upper - b[method].beta_ci_lower) >= (row.beta_ci_upper - row.beta_ci_lower) * (1 - 1e-9)


@settings(**R_SETTINGS)
@given(k=st.integers(4, 10), seed=st.integers(0, 10_000), data=st.data())
def test_harmonisation_never_changes_the_count_silently(tmp_path, k, seed, data):
    tmp_path = fresh(tmp_path)
    """Every extracted instrument is either analysed or counted as dropped, with the reason."""
    bx, by, sx, sy = _summary_statistics(k, seed)
    alleles = [ALLELES[i % len(ALLELES)] for i in range(k)]
    breaks = data.draw(st.lists(st.booleans(), min_size=k, max_size=k))
    outcome_alleles = [("A", "A") if broken else pair for broken, pair in zip(breaks, alleles)]
    if k - sum(breaks) < 3:
        return
    completed, out = run_pair(tmp_path, bx, by, sx, sy, alleles=alleles, outcome_alleles=outcome_alleles)
    assert completed.returncode == 0, completed.stdout + completed.stderr
    result = parsed(out)
    h = result.harmonisation
    assert h["exposure_instruments"] == k
    assert h["retained"] == result.n_instruments == k - sum(breaks)
    assert h["dropped_other"] + h["dropped_palindromic_ambiguous"] == sum(breaks)
