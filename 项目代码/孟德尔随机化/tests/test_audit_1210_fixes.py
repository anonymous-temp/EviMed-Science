"""Audit 2026-12-10 MR fixes: effect scale (W3-1), local Z/LOG10P (E2-11), relaxed threshold (W3-2)."""

import json
import math
import shutil
import subprocess

import pandas as pd
import pytest

from mr_agent.analysis.validators import validate_result
from mr_agent.models import ColumnMapping, DataSource, MRAnalysisResult, MRResult, SessionState
from mr_agent.paper.generator import PaperGenerator
from mr_agent.source_context import outcome_effect_type
from mr_agent.tools import gwas
from mr_agent.tools import mr_executor as ex
from r_scripts import templates

NEEDS_R = pytest.mark.skipif(shutil.which("Rscript") is None, reason="Rscript is unavailable")


# ---------------------------------------------------------------- scale from metadata

def test_effect_type_comes_from_dataset_metadata_only():
    assert outcome_effect_type(case_count=12000, control_count=40000) == "binary"
    assert outcome_effect_type(case_control_study=True) == "binary"
    assert outcome_effect_type(case_control_study=False) == "continuous"
    assert outcome_effect_type(declared="continuous") == "continuous"
    assert outcome_effect_type() == "unknown"
    assert outcome_effect_type(case_count=None, control_count=None) == "unknown"


def test_opengwas_entry_carries_its_scale_not_a_guess_from_the_trait():
    binary = gwas._dict_to_gwas_entry({"id": "ieu-a-7", "trait": "Coronary heart disease", "ncase": 60801, "ncontrol": 123504})
    other = gwas._dict_to_gwas_entry({"id": "ieu-a-2", "trait": "Body mass index", "sample_size": 339224})
    assert binary.effect_type == "binary"
    assert other.effect_type == "unknown"  # no metadata, so no claim; the trait name is never read


# ---------------------------------------------------------------- templates

def _local_both(outcome_type):
    exposure = DataSource(source_type="local_file", file_path="/tmp/e.csv", trait_name="e", effect_type="binary")
    outcome = DataSource(source_type="local_file", file_path="/tmp/o.csv", trait_name="o", effect_type=outcome_type)
    from pathlib import Path
    return ex._build_local_both_script(exposure, outcome, Path("/tmp/out"), "", [5e-8])


@pytest.mark.parametrize("kind,has_or", [("binary", True), ("continuous", False), ("unknown", False)])
def test_ratio_columns_are_written_only_for_a_binary_outcome(kind, has_or):
    from pathlib import Path
    scripts = {
        "standard": ex._build_standard_script("a", "b", Path("/tmp/o"), "", [5e-8, 5e-6], kind),
        "both": _local_both(kind),
    }
    for name, script in scripts.items():
        assert ("mr_table$or <- exp(mr_table$b)" in script) is has_or, name
        assert ("corrected_or" in script) is has_or, name
        assert "mr_res <- mr(dat)\n" in script, name


@NEEDS_R
@pytest.mark.parametrize("kind", ["binary", "continuous", "unknown"])
def test_rendered_scripts_are_valid_r(tmp_path, kind):
    path = tmp_path / "script.R"
    path.write_text(_local_both(kind))
    done = subprocess.run(["Rscript", "--vanilla", "-e", f'invisible(parse(file="{path}"))'], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr


def test_forest_axis_follows_the_scale():
    ratio = templates.forest_format_args(["binary", "binary"])
    assert ratio["forest_label"].startswith("Odds Ratio") and ratio["forest_null"] == "1"
    for kinds in (["binary", "continuous"], ["unknown"], []):
        beta = templates.forest_format_args(kinds)
        assert beta["forest_label"].startswith("Beta") and beta["forest_null"] == "0"
        assert "exp(" not in beta["forest_effect_lines"]


# ---------------------------------------------------------------- result and writers

def _result(kind, with_or):
    item = MRResult(
        method="Inverse variance weighted", nsnp=20, beta=0.10, se=0.03, pval=0.0008,
        **({"or_value": math.exp(0.10), "ci_lower": 1.04, "ci_upper": 1.17} if with_or else {}),
    )
    return MRAnalysisResult(
        exposure_id="e", outcome_id="o", exposure_name="BMI", outcome_name="LDL", n_instruments=20,
        mr_results=[item], f_statistic_mean=40.0, outcome_effect_type=kind,
    )


def _generator(results, language="en"):
    state = SessionState()
    state.analysis_results = results
    return PaperGenerator(llm=None, state=state, language=language)


def test_executor_strips_ratio_scale_from_a_non_binary_outcome():
    for kind in ("continuous", "unknown"):
        result = _result(kind, with_or=True)
        ex._drop_ratio_scale(result)
        assert result.mr_results[0].or_value is None and result.mr_results[0].ci_lower is None
    result = _result("binary", with_or=True)
    ex._drop_ratio_scale(result)
    assert result.mr_results[0].or_value is not None


def test_results_csv_without_ratio_columns_parses_to_no_odds_ratio(tmp_path):
    pd.DataFrame([{"method": "Inverse variance weighted", "nsnp": 20, "b": 0.1, "se": 0.03, "pval": 0.001}]).to_csv(
        tmp_path / "mr_results.csv", index=False)
    result = MRAnalysisResult(exposure_id="e", outcome_id="o")
    ex._parse_mr_csv(result, tmp_path)
    assert result.mr_results[0].or_value is None


@pytest.mark.parametrize("language", ["en", "zh"])
@pytest.mark.parametrize("kind", ["continuous", "unknown"])
def test_no_odds_ratio_is_printed_for_a_non_binary_outcome(kind, language):
    result = _result(kind, with_or=False)
    generator = _generator([result], language)
    texts = [
        generator._grounded_results([result]), generator._grounded_abstract([result]),
        generator._grounded_table2([result]), generator._grounded_limitations([result]),
    ]
    joined = "\n".join(texts)
    assert "OR=" not in joined and "| OR |" not in joined
    assert "beta=0.1000" in joined
    assert "beta 95% CI" in texts[2]
    notice = texts[3]
    if kind == "unknown":
        assert ("效应尺度" in notice) if language == "zh" else ("could not be established" in notice)
    else:
        assert ("连续性状" in notice) if language == "zh" else ("continuous trait" in notice)


def test_binary_outcome_still_reports_the_odds_ratio():
    result = _result("binary", with_or=True)
    generator = _generator([result])
    assert "OR=1.105" in generator._grounded_results([result])
    assert "| OR |" in generator._grounded_table2([result])
    assert "continuous" not in generator._grounded_limitations([result])


def test_unknown_scale_is_a_validation_warning():
    warnings = validate_result(_result("unknown", with_or=False)).warnings
    assert any("could not be established" in item for item in warnings)
    assert not any("could not be established" in item for item in validate_result(_result("binary", with_or=True)).warnings)


# ---------------------------------------------------------------- E2-11

def _read_block_order(script):
    return script.index("Derive beta"), script.index("format_data(")


def test_derivation_runs_before_format_data_reads_the_file():
    from pathlib import Path
    mapping = ColumnMapping(beta="beta", se="se", z_score_column="Zscore", log10p="LOG10P", samplesize="N", eaf="eaf")
    source = DataSource(source_type="local_file", file_path="/tmp/e.csv", trait_name="e", column_mapping=mapping)
    outcome = DataSource(source_type="local_file", file_path="/tmp/o.csv", trait_name="o", column_mapping=mapping)
    script = ex._build_local_both_script(source, outcome, Path("/tmp/out"), "", [5e-8])
    for var in ("raw_exp", "raw_out"):
        derived = script.index(f'{var}[["beta"]]')
        read = script.index("format_data(", script.index(f"{var} <- read.csv"))
        assert derived < read, var
        assert script.index(f'{var}[["pval"]] <- 10^', script.index(f"{var} <- read.csv")) < read


@NEEDS_R
def test_z_with_n_and_eaf_gives_beta_and_se(tmp_path):
    frame = pd.DataFrame({"SNP": ["rs1", "rs2"], "Zscore": [6.0, -5.5], "N": [30000, 31000], "eaf": [0.3, 0.45], "LOG10P": [8.0, 6.7]})
    frame.to_csv(tmp_path / "in.csv", index=False)
    mapping = ColumnMapping(beta="beta", se="se", pval="pval", z_score_column="Zscore", log10p="LOG10P", samplesize="N", eaf="eaf")
    code = (
        f'raw_exp <- read.csv("{tmp_path / "in.csv"}")\n'
        + ex._build_zscore_block(mapping) + ex._build_log10p_block(mapping)
        + f'write.csv(raw_exp, "{tmp_path / "out.csv"}", row.names=FALSE)\n'
    )
    done = subprocess.run(["Rscript", "--vanilla", "-e", code], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    out = pd.read_csv(tmp_path / "out.csv")
    for i, row in frame.iterrows():
        denom = math.sqrt(2 * row.eaf * (1 - row.eaf) * (row.N + row.Zscore ** 2))
        assert out.beta[i] == pytest.approx(row.Zscore / denom)
        assert out.se[i] == pytest.approx(1 / denom)
        assert out.beta[i] / out.se[i] == pytest.approx(row.Zscore)
        assert out.pval[i] == pytest.approx(10 ** -row.LOG10P)


@NEEDS_R
def test_z_with_se_keeps_the_se_and_derives_beta(tmp_path):
    pd.DataFrame({"SNP": ["rs1"], "Z": [4.0], "se": [0.02]}).to_csv(tmp_path / "in.csv", index=False)
    mapping = ColumnMapping(beta="beta", se="se", z_score_column="Z")
    code = (f'raw_exp <- read.csv("{tmp_path / "in.csv"}")\n' + ex._build_zscore_block(mapping)
            + f'write.csv(raw_exp, "{tmp_path / "out.csv"}", row.names=FALSE)\n')
    assert subprocess.run(["Rscript", "--vanilla", "-e", code], capture_output=True, text=True).returncode == 0
    assert pd.read_csv(tmp_path / "out.csv").beta[0] == pytest.approx(0.08)


# ---------------------------------------------------------------- W3-2

def test_the_template_records_the_threshold_actually_used():
    from pathlib import Path
    standard = ex._build_standard_script("a", "b", Path("/tmp/o"), "", [5e-8, 5e-6, 5e-5], "binary")
    assert "used_pval_threshold <- thresh" in standard
    assert "used_pval_relaxed <- (thresh > thresholds[1])" in standard
    assert "pval_threshold=used_pval_threshold, pval_threshold_relaxed=used_pval_relaxed" in standard
    outcome_local = ex._build_local_outcome_script(
        DataSource(gwas_id="a", trait_name="a"),
        DataSource(source_type="local_file", file_path="/tmp/o.csv", trait_name="o", column_mapping=ColumnMapping()),
        Path("/tmp/o"), "", [5e-8, 5e-6, 5e-5])
    assert "used_pval_threshold <- thresh" in outcome_local
    assert "pval_threshold=used_pval_threshold" in outcome_local


def test_summary_parse_keeps_the_relaxed_flag(tmp_path):
    (tmp_path / "mr_summary.json").write_text(json.dumps(
        {"n_instruments": 5, "pval_threshold": 5e-5, "pval_threshold_relaxed": True, "skipped_analyses": []}))
    result = MRAnalysisResult(exposure_id="e", outcome_id="o")
    ex._parse_summary(result, tmp_path)
    assert result.pval_threshold == 5e-5 and result.instrument_threshold_relaxed is True
    (tmp_path / "mr_summary.json").write_text(json.dumps({"n_instruments": 5, "pval_threshold": 5e-8, "skipped_analyses": []}))
    fresh = MRAnalysisResult(exposure_id="e", outcome_id="o")
    ex._parse_summary(fresh, tmp_path)
    assert fresh.instrument_threshold_relaxed is False


@pytest.mark.parametrize("language,phrase", [("en", "not genome-wide significance"), ("zh", "不是全基因组显著性")])
def test_a_relaxed_threshold_is_never_reported_as_genome_wide(language, phrase, monkeypatch):
    # Plot inspection needs PyPDF2, which is not what is under test here.
    monkeypatch.setattr("mr_agent.analysis.delivery.diagnostic_plot_checks", lambda result: {"loo_plot": {"status": "missing"}})
    result = _result("binary", with_or=True)
    result.pval_threshold = 5e-5
    result.instrument_threshold_relaxed = True
    generator = _generator([result], language)
    assert phrase in generator._grounded_methods([result])
    assert phrase in generator._grounded_limitations([result])
    assert any("relaxed" in item for item in validate_result(result).warnings)
    clean = _result("binary", with_or=True)
    assert phrase not in _generator([clean], language)._grounded_methods([clean])
