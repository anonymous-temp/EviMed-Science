"""No "statistical power" without a causal effect (W2-8).

`_check_power` computed Phi(sqrt(N R^2 / k) - z): instrument strength per SNP with no effect term, from the outcome N,
and from a fabricated N = 10,000 when no N was known; its "Low statistical power" warning reached the agent message and
the runner's failure detail while the paper said formal power analysis was not executed. The check is gone: power is
research_calculate `mr.power`, which requires a causal effect or a target power.
"""
from __future__ import annotations

import math

from mr_agent.analysis import validators
from mr_agent.models import MRAnalysisResult, MRResult


def _result(n_instruments=4, f_mean=12.0, outcome_n=None):
    item = MRResult(method="Inverse variance weighted", nsnp=n_instruments, beta=0.10, se=0.03, pval=0.0008,
                    or_value=math.exp(0.10), ci_lower=1.04, ci_upper=1.17)
    return MRAnalysisResult(exposure_id="e", outcome_id="o", n_instruments=n_instruments, mr_results=[item],
                            f_statistic_mean=f_mean, outcome_effect_type="binary",
                            **({"sample_size_outcome": outcome_n} if outcome_n else {}))


def test_no_power_metric_or_warning_without_a_sample_size():
    report = validators.validate_result(_result())
    assert "statistical_power" not in report.metrics
    assert not any("power" in warning.lower() for warning in report.warnings)
    assert not any("10000" in warning or "10,000" in warning for warning in report.warnings)


def test_no_power_metric_with_a_sample_size_either():
    report = validators.validate_result(_result(outcome_n=5000))
    assert "statistical_power" not in report.metrics and "sample_size_used" not in report.metrics
    assert not any("power" in warning.lower() for warning in report.warnings)


def test_the_effect_free_power_functions_are_gone():
    assert not hasattr(validators, "_check_power") and not hasattr(validators, "_calculate_power")


def test_other_quality_checks_still_run():
    # Positive control: three instruments or fewer still earn the instrument warning.
    report = validators.validate_result(_result(n_instruments=2, f_mean=40.0))
    assert report.warnings and report.passed in (True, False)
