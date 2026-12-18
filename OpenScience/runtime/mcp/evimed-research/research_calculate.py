"""Frozen aggregate calculations on the control plane's owned engine jobs.

The runtime sends a method and an existing aggregate input path. The control
plane preserves the bytes, admits fixed code/environment identities and binds
actual completed engine receipts to immutable results. No recipe, executable,
connection credential or patient-level table is supplied by the model.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

import public_sources
from execution_context import validate_context

# What each method reads from its frozen input file, written as an input that
# runs. Every key is one its engine requires, except a key ending in `?`, which
# may be left out; a tuple holds the alternatives a key admits, first the one
# an example takes; a list is an array. `also` holds further inputs that run,
# for what a note says in words.
#
# The engines check these shapes themselves and answer a wrong one with a
# failed job that names no key. The description used to offer meta.dl
# `studies {id,label,yi,vi}` and nothing else, and maxNodes as an option:
# an input written from it was one the executor refuses. So the description
# is rendered from this table, `calculate` takes its parameter names from it,
# and tests hold it to the validators that run: deterministic_replay.py for
# the first three methods and the VCR engine for all aggregate scenarios.
_TWO_ARM = {"kind": ("two_arm_fixed",)}
_BINARY = {"type": ("binary",)}
_TIME_TO_EVENT = {"endpoint": {"type": ("time_to_event",)}, "truth": {"hazardRatio": 0.7, "controlMedian": 12}}
_ANALYSIS = {"alpha": 0.05, "power": 0.8, "sided": 2}
METHOD_INPUTS = {
    "meta.dl": {
        "input": {"studies": [{"id": "s1", "label": "Study 1", "yi": 0.12, "vi": 0.04},
                              {"id": "s2", "label": "Study 2", "yi": 0.3, "vi": 0.09}],
                  "effectMeasure": ("MD", "SMD", "RD", "OR", "RR", "HR", "IRR"), "outcome": "Outcome"},
        "note": "two or more studies with distinct ids; yi is a study's effect on the analysis scale (the natural log "
                "for OR, RR, HR, IRR) and vi its variance, above 0. Two studies are pooled with their own estimated "
                "between-study variance (that estimate is very imprecise at two); a prediction interval needs three "
                "studies and is withheld below that, with the reason. DerSimonian-Laird with a Wald interval only: an "
                "input naming another model is declined; use meta.re",
    },
    "meta.re": {
        "input": {"studies": [{"id": "s1", "label": "Study 1", "yi": 0.12, "vi": 0.04},
                              {"id": "s2", "label": "Study 2", "yi": 0.3, "vi": 0.09}],
                  "effectMeasure": ("MD", "SMD", "RD", "OR", "RR", "HR", "IRR"), "outcome": "Outcome",
                  "model": ("reml_hksj", "reml_wald", "dl_hksj", "dl_wald", "fixed")},
        "note": "pooling with a named model: reml_hksj (REML tau-squared, Hartung-Knapp-Sidik-Jonkman t interval floored "
                "at the ordinary one) suits a few studies; reml_wald, dl_hksj, dl_wald, or fixed (inverse variance). yi on "
                "the analysis scale (natural log for ratios), vi above 0; a prediction interval from three studies, "
                "withheld below that with the reason",
    },
    "faers.signals": {
        "input": {"tables": [{"id": "T1", "a": 10, "b": 90, "c": 20, "d": 1880}]},
        "note": "2x2 counts, integers of 0 or more, one table per id: a the drug with the event, b the drug with other "
                "events, c other drugs with the event, d other drugs with other events. No continuity correction unless "
                "parameters.correction names one: a zero-cell table is then reported not estimable. Each panel carries "
                "the shrunk IC with IC025 and, for several tables, Benjamini-Hochberg q values",
        "parameters": {"optional": ("yates", "correctZeroCells", "correction")},
    },
    "bibliometric.network": {
        "input": {"edges": [{"source": "A", "target": "B", "weight": 2, "source_freq": 8, "target_freq": 7}]},
        "note": "each pair once; weight is the pair's co-occurrence count, source_freq and target_freq each node's own "
                "frequency, all above 0",
        "parameters": {"required": ("maxNodes",)},
    },
    "design.analytic": {
        "input": {"scenario": (
            {"design": _TWO_ARM, "endpoint": {"type": ("continuous",)}, "truth": {"effect": 5, "sd?": 12},
             "analysis?": {"alpha?": 0.05, "power?": 0.8, "sided?": 2}},
            {"design": _TWO_ARM, "endpoint": _BINARY, "truth": {"controlRate": 0.3, "treatmentRate": 0.45}},
            {"design": _TWO_ARM, **_TIME_TO_EVENT},
            {"design": {"kind": ("group_sequential",), "informationRates": [0.5, 1]}, **_TIME_TO_EVENT},
            {"design": {"kind": ("simon_two_stage",)}, "endpoint": _BINARY,
             "truth": {"nullRate": 0.2, "alternativeRate": 0.4}},
            {"design": {"kind": ("single_arm",), "n": 40}, "endpoint": _BINARY,
             "truth": {"nullRate": 0.2, "responseRate": 0.4},
             "analysis": {"method": ("exact_binomial",), "alternative": ("greater", "less")}},
        )},
        "also": (
            {"scenario": {"design": {"kind": "two_arm_fixed"}, "endpoint": {"type": "binary"},
                          "truth": {"controlRate": 0.3, "treatmentRate": 0.45}, "analysis": _ANALYSIS}},
            {"scenario": {"design": {"kind": "two_arm_fixed"}, "endpoint": {"type": "time_to_event"},
                          "truth": {"hazardRatio": 0.7, "controlMedian": 12}, "analysis": _ANALYSIS}},
            {"scenario": {"design": {"kind": "group_sequential", "informationRates": [0.5, 1]},
                          "endpoint": {"type": "time_to_event"},
                          "truth": {"hazardRatio": 0.7, "controlMedian": 12}, "analysis": _ANALYSIS}},
        ),
        "note": "analysis defaults: alpha 0.025, power 0.9, sided 1; sd 1; informationRates end at 1. "
                "Continuous/binary sizing uses normal approximation: ceil each arm, then sum. "
                "Continuous is not exact t sizing; checked t power may be below target",
    },
    "comparator.evalue": {
        "input": {"scenario": {"riskRatio": 3.9, "confidenceLimit?": 1.8,
                               "scale?": ("risk_ratio", "odds_ratio", "hazard_ratio"), "rare?": False}},
        "note": "riskRatio is the estimate on that scale and confidenceLimit the interval limit nearer 1; rare reads "
                "an odds or hazard ratio of a rare outcome as a risk ratio",
    },
}

METHOD_INPUTS.update({
    "mr.power": {
        "input": {"scenario": (
            {"outcome": ("continuous",), "sampleSize": 50000, "r2": 0.02, "causalEffect": 0.1, "alpha?": 0.05},
            {"outcome": ("binary",), "sampleSize": 50000, "caseFraction": 0.3, "r2": 0.02, "oddsRatio": 1.2, "alpha?": 0.05},
            {"outcome": ("continuous",), "sampleSize": 50000, "meanF": 40, "instruments": 10, "exposureSampleSize": 100000,
             "targetPower": 0.8},
        )},
        "also": ({"scenario": {"outcome": "binary", "sampleSize": 50000, "caseFraction": 0.3, "r2": 0.02, "causalEffect": 0.18}},
                 {"scenario": {"outcome": "binary", "sampleSize": 50000, "caseFraction": 0.3, "r2": 0.02, "targetPower": 0.8}}),
        "note": "power to detect a stated causal effect (per SD of exposure; outcome SD units, or log odds / oddsRatio for a "
                "binary outcome with its case fraction), or with targetPower the minimum detectable effect; never power "
                "without an effect. Instrument strength as R-squared, or mean F with the instrument count and exposure "
                "sample (Brion 2013; Burgess 2014)",
    },
    "mr.overlap_bias": {
        "input": {"overlapFraction": 0.5, "meanF": 30, "observationalEstimate": 0.3, "causalEstimate?": 0},
        "note": "approximate bias of a two-sample IVW estimate towards the observational association when the samples "
                "overlap: overlap x (observational - causal) / mean F (Burgess, Davies & Thompson 2016); causalEstimate "
                "defaults to the null",
    },
    "review.consistency": {
        "input": {"items": [(
            {"id": "r1", "kind": ("test",), "test": ("t", "F", "chi2", "z", "r"), "statistic": 2.2, "df1?": 30, "df2?": 2,
             "reportedP": 0.04, "comparison?": ("=", "<", ">")},
            {"id": "r2", "kind": ("ci_p",), "scale": ("ratio", "difference"), "estimate": 0.81, "ciLow": 0.7,
             "ciHigh": 0.94, "reportedP": 0.005, "comparison?": ("=", "<", ">")},
            {"id": "r3", "kind": ("grim",), "mean": 5.19, "n": 28, "items?": 1, "decimals?": 2},
            {"id": "r4", "kind": ("percent",), "numerator": 17, "denominator": 46, "percent": 37.0, "decimals?": 1},
        )]},
        "note": "printed statistics a reader extracted, checked by code: P from a test statistic and its df (statcheck), "
                "P against a 95% interval (Altman-Bland), a mean of integer data against n (GRIM), a percentage against "
                "its count. Each item is consistent, inconsistent or not_checkable (a missing df is not checkable); "
                "zero items is reported as zero checked",
    },
    "design.simulate": {
        "input": {"scenario": {"design": {"kind": "two_arm_fixed", "nTreat": 100, "nControl?": 100},
            "endpoint": {"type": "binary"}, "truth": {"controlRate": 0.3, "treatmentRate": 0.5},
            "analysis?": {"method?": "logistic"}}, "seed?": 1, "replicates?": 1000},
        "note": "Monte Carlo power, bias and duration have simulation uncertainty; seed and 1-100000 requested replicates are optional; method precision floors may raise the planned count",
    },
    "design.assurance": {
        "input": {"scenario": {"design": {"allocation?": 0.5, "events": 300}, "endpoint": {"type": "time_to_event"},
            "designPrior": {"mean": -0.3, "sd": 0.15}, "analysis?": {"alpha?": 0.025, "sided?": 1}}, "seed?": 1, "replicates?": 1000},
        "note": "assurance averages power over the specified design prior; it is not power at one fixed effect",
    },
    "accrual.poisson_gamma": {
        "input": {"scenario": {"sites": [{"id": "a", "alpha": 2, "beta": 4, "startTime": 0}], "target": 120, "byTimes?": [6, 12, 18]},
            "seed?": 1, "replicates?": 1000},
        "note": "mathematical accrual assumptions; no recruitment, referral, contact or operational records are created",
    },
    "comparator.map_prior": {
        "input": {"scenario": {"historical": {"events": [12, 15, 9], "n": [60, 70, 50]},
            "tauPrior?": {"kind": "half_normal", "scale": 0.5}, "components?": 2, "robustWeight?": 0.2}, "seed?": 1, "replicates?": 1000},
        "note": "historical aggregate arms form an explicitly sourced prior; exchangeability is an assumption, not demonstrated by pooling",
    },
})

_TWO_GROUPS = {"nTreat": 40, "nControl?": 40}
_POINTS = [{"time": 0, "surv": 1}, {"time": 1, "surv": 0.9}, {"time": 2, "surv": 0.8}]
_RISK_TABLE = [{"time": 0, "atRisk": 10}, {"time": 2, "atRisk": 8}]
_KM_ARM = {"curve": _POINTS, "riskTable": _RISK_TABLE, "totalEvents?": 2}
_DOSE_STUDIES = [{"studyId": "s1", "type": "ci", "rows": [
    {"dose": 0, "effect": 0, "cases": 25, "n": 200},
    {"dose": 10, "effect": 0.2, "se": 0.28, "cases": 30, "n": 200},
    {"dose": 20, "effect": 0.4, "se": 0.28, "cases": 37, "n": 200},
]}]


def _source_parameter(value):
    return {"value": value, "basis": "assumed"}


METHOD_INPUTS.update({
    "evidence.pool": {
        "input": {"scenario": {"studies": [{"studyId": "s1", "estimate": -.2, "se": .1},
                                            {"studyId": "s2", "estimate": -.3, "se": .15}],
                               "method?": "random_effects_reml", "scale?": "log",
                               "tauPrior?": {"kind": "half_normal", "scale": .5}}},
        "note": "Pool comparable effects on the analysis scale; tauPrior enables Bayesian pooling.",
    },
    "evidence.reconstruct_km": {
        "input": {"scenario": (
            {**_KM_ARM, "treatmentArm?": _KM_ARM,
             "provenance": {"kind": "digitizer", "tool": "curve_digitize"}},
            {"curve": _POINTS, "initialAtRisk": 10, "totalEvents?": 2,
             "provenance": {"kind": "digitizer", "tool": "supplementary-table script"}},
        )},
        "note": "Use curve_digitize or script-read supplementary table points, never visual estimates by the model; prefer published risk counts and event totals.",
    },
    "evidence.network": {
        "input": {"scenario": {"measure": "odds_ratio", "direction": "lower_better",
                               "studies": [{"studyId": label, "contrasts": [
                                   {"treatment": "B", "comparator": "A", "effect": effect, "se": .2}]}
                                   for label, effect in (("s1", -.2), ("s2", -.3))],
                               "reference?": "A", "model?": "common"}},
        "note": "Contrasts must connect the network; use log ratios.",
    },
    "evidence.dose_response": {
        "input": {"scenario": {"studies": _DOSE_STUDIES, "covariance?": "indep", "predictAt?": [10, 20]}},
        "note": "Use grouped doses with log effects; counts reconstruct shared-reference covariance by default.",
    },
    "evidence.shrinkage": {
        "input": {"scenario": {"scale": ("identity", "log"), "values": [
            {"estimate": .3, "se": .1, "futureSe?": .08}]}},
        "note": "Null-zero effects use a Cochrane-derived prior.",
    },
    "design.grid": {
        "input": {"scenario": {"design": {"kind": "two_arm_fixed", "nTreat": 80, "nControl?": 80},
                               "endpoint": _BINARY, "truth": {"controlRate": .3, "treatmentRate": .5},
                               "designs": [{"nTreat?": 100}], "truths": [{"treatmentRate?": .45}],
                               "targetMcse?": .01}, "seed?": 1, "replicates?": 5000},
        "note": "Cross design and truth overrides of the base scenario.",
    },
    "design.procova": {
        "input": {"scenario": {"truth": {"effect": 5, "sd?": 12},
                               "prognostic": {"rho": .5, "rhoOrdinary?": .2, "lambda?": .8, "gamma?": 1.1}}},
        "note": "Savings assume the out-of-sample correlation, transport discount and variance inflation.",
    },
    "design.confirmatory": {
        "input": {"scenario": {"design": {"kind": "futility_group_sequential", "informationRates": [.5, 1],
                                          "futility?": {"binding?": False}},
                               "endpoint": {"type": "continuous"}, "hypothesis": {"direction": "higher_better"},
                               "truth": {"plannedEffect": .4, "sd?": 1}},
                  "seed?": 1, "replicates?": 20000},
        "note": "Operating characteristics assume the planned effect and interim rules.",
    },
    "design.dose": {
        "input": {"scenario": {"design": {"kind": ("three_plus_three", "boin", "keyboard", "crm"),
                                          "targetToxicity?": .3},
                               "truth": {"toxicity": [.1, .25, .45]}}, "seed?": 1, "replicates?": 5000},
        "note": "Dose-finding simulations assume the stated monotone toxicity curve.",
    },
    "design.bayesian": {
        "input": {"scenario": {"design": {"kind": ("bop2", "predictive_monitoring"), "maxN": 30,
                                          "lookEvery?": 10, "prior?": {"a": 1, "b": 1}},
                               "truth": {"nullRate": .2, "alternativeRate": .45}}},
        "note": "Phase II decision probabilities follow the stated rates and prior.",
    },
    "design.win_ratio": {
        "input": {"scenario": {"design": {"nTreat": 30, "nControl?": 30, "followup": 12},
                               "truth": {"death": {"hazardRatio": .8, "controlMedian": 24},
                                         "score": {"shift": .3, "sd?": 1, "threshold?": .1}, "correlation?": .3},
                               "timeUnit?": "months"},
                  "seed?": 1, "replicates?": 20000},
        "note": "Death takes priority in the composite and the stated correlation links its components.",
    },
    "comparator.negative_control": {
        "input": {"scenario": {"controls": [{"name": "Control 1", "estimate": .12, "se": .1}],
                               "effectScale?": "log_risk_ratio",
                               "primary?": {"estimate": .4, "se": .12}}},
        "note": "Controls are assumed unaffected by exposure; use a common log scale.",
    },
    "comparator.tipping_point": {
        "input": {"scenario": {"endpoint": _BINARY, "design": {"kind": "two_arm"},
                               "counts": {arm: {"n": 60, "responders": responders, "missing": 5}
                                          for arm, responders in (("treatment", 24), ("control", 12))},
                               "analysis": {"method": ("fisher_exact", "risk_difference"), "alpha?": .05, "sided?": 2}}},
        "note": "Arm totals include missing outcomes; responders are observed.",
    },
    "comparator.bias_analysis": {
        "input": {"scenario": {"scale": "risk_ratio", "estimate": 1.8, "se": .15,
                               "probabilistic?": {"bias": {"family": "uniform", "min": 1.1, "max": 1.4}}},
                  "seed?": 1, "replicates?": 20000},
        "note": "Ratio SEs are on the log scale and bias values are sensitivity assumptions.",
    },
    "comparator.borrowing": {
        "input": {"scenario": {"endpoint": _BINARY, "historical": {"n": 80, "responders": 20},
                               "current": {"n": 60, "responders": 18}, "treatment?": {"n": 60, "responders": 29},
                               "prior": {"kind": "power", "a0": .3}}},
        "note": "Borrowing assumes the external arm is sufficiently comparable.",
    },
    "population.scenario": {
        "input": {"scenario": {"population": {"variables": [
            {"family": "normal", "name": "age", "mean": 60, "sd": 8}]},
                               "n?": 200}, "seed?": 1},
        "note": "Synthetic profiles use stated distributions and dependence.",
    },
    "population.literature": {
        "input": {"scenario": {"baselineTable": [{"variable": "age", "mean": 60, "sd": 8}],
                               "n?": 200, "correlation?": [[1]], "correlationSource?": "assumed"}, "seed?": 1},
        "note": "Marginal summaries leave correlation to be sourced or assumed.",
    },
    "patients.continuous": {
        "input": {"scenario": {"design": _TWO_GROUPS, "endpoint": {"type": "continuous"},
                               "truth": {"effect": 5, "sd?": 12}}, "seed?": 1},
        "note": "Synthetic outcomes assume the given difference and spread.",
    },
    "patients.binary": {
        "input": {"scenario": {"design": _TWO_GROUPS, "endpoint": _BINARY,
                               "truth": {"controlRate": .3, "treatmentRate": .5}}, "seed?": 1},
        "note": "Synthetic outcomes assume the given response probabilities.",
    },
    "patients.time_to_event": {
        "input": {"scenario": {"design": _TWO_GROUPS, **_TIME_TO_EVENT, "timeUnit?": "months"}, "seed?": 1},
        "note": "Assumes exponential control survival and a constant hazard ratio.",
    },
    "patients.longitudinal": {
        "input": {"scenario": {"design": _TWO_GROUPS, "endpoint": {"type": "continuous"}, "visits": [0, 3, 6],
                               "truth": {"effect": -.2, "intercept?": 15, "slope?": .3},
                               "dropoutPerVisit?": .04}, "seed?": 1},
        "note": "Synthetic trajectories assume the stated visit schedule and slope difference.",
    },
    "patients.progression": {
        "input": {"scenario": {"endpoint": {"type": "continuous"}, "design": {"nTreat": 20, "nControl": 20},
                               "timeUnit": "months", "visits": [0, 3, 6],
                               "model": {"family": "linear", "slope": _source_parameter(.3),
                                         "betweenPersonSd": _source_parameter(.1)},
                               "baseline": {"mean": _source_parameter(15), "sd": _source_parameter(2)},
                               "residualSd": _source_parameter(1), "treatment": {"slowing": _source_parameter(.3)}},
                  "seed?": 1, "replicates?": 20000},
        "note": "Power assumes the stated progression and treatment effect.",
    },
})
METHODS = tuple(METHOD_INPUTS)

# Why the executor declines a calculation, in its closed vocabulary (the `refusals` of each method's record in
# method_records.json; a test holds this table to it). A refusal declines that one calculation: it names what
# to correct, and no other result is touched.
REFUSAL_REASONS = {
    "replay_single_study": "meta.dl needs at least two studies; one study has nothing to pool and no between-study variance.",
    "replay_duplicate_study_ids": "Two studies share an id, so the same study would be counted twice; give each study one row.",
    "replay_nonpositive_variance": "A study variance is zero or negative; each vi must be above 0.",
    "replay_nonfinite_value": "A value is not a finite number (NaN or infinity); a missing value must be left out or supplied, not passed on.",
    "replay_not_estimable": "Every table has a zero cell and no continuity correction was named, so no ratio is estimable.",
    "replay_estimator_not_dl": "meta.dl runs DerSimonian-Laird with a Wald interval only; for another model use meta.re.",
    "replay_duplicate_table_ids": "Two tables share an id, so the same pair would be counted twice; give each pair one table.",
    "replay_empty_table": "A table has no reports at all (a, b, c and d are all 0).",
    "replay_duplicate_edges": "The same pair of nodes appears twice, and the graph would silently keep only one of the counts.",
    "replay_self_loop_edge": "An edge joins a node to itself.",
}
MAX_RESPONSE_BYTES = 4 * 1024 * 1024
TIMEOUT_SECONDS = 30
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}")


class ResearchCalculateError(Exception):
    def __init__(self, code, message, retryable=False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect())


def _shape(value):
    """An input as the description writes it: keys, `[]` for an array, `|` between a key's alternatives."""
    if isinstance(value, dict):
        return "{%s}" % ",".join(key + _shape(item) for key, item in value.items())
    if isinstance(value, list):
        return "[%s]" % _shape(value[0])
    if isinstance(value, tuple):
        return ":" + "|".join(_shape(item) if isinstance(item, dict) else item for item in value)
    return ""


def _example(value):
    """The fullest input a shape describes with each key's first alternative: one the engine admits (the parity tests run it)."""
    if isinstance(value, dict):
        return {key.removesuffix("?"): _example(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_example(item) for item in value]
    if isinstance(value, tuple):
        return _example(value[0])
    return value


def describe(method=None):
    """A method's input, read on demand: the description names the methods, and a turn pays for one method's shape only
    when it is about to write that input (2026-12-03, 31 methods would have made every request carry 8 KB)."""
    if method is None:
        return {"status": "success", "summary": "Methods this tool runs; describe one before writing its input.",
                "data": {"methods": {name: METHOD_INPUTS[name]["note"].split(";")[0][:160] for name in METHODS}}}
    if method not in METHODS:
        raise ResearchCalculateError("result_input_invalid", "Select an admitted deterministic method.")
    spec = METHOD_INPUTS[method]
    parameters = spec.get("parameters", {})
    return {"status": "success", "summary": "The input %s reads." % method, "data": {
        "method": method, "inputShape": _shape(spec["input"]), "example": _example(spec["input"]), "note": spec["note"],
        **({"parameters": {"required": list(parameters.get("required", ())), "optional": list(parameters.get("optional", ()))}}
           if parameters else {}),
        "shapeLegend": "? optional key, | alternatives, [] an array of such objects"}}


FAMILIES = (
    ("meta.", "pooling"), ("evidence.", "pooling with cross-checks, Kaplan-Meier reconstruction, network, "
     "dose-response, shrinkage"), ("faers.", "disproportionality"), ("bibliometric.", "co-occurrence network"),
    ("mr.", "MR power, sample-overlap bias"), ("review.", "reporting consistency"),
    ("design.", "sample size, power, simulation, assurance, grid, PROCOVA, confirmatory, dose finding, Bayesian, win ratio"),
    ("comparator.", "E-value, MAP prior, negative control, tipping point, bias analysis, borrowing"),
    ("accrual.", "accrual forecast"), ("population.", "simulated populations from stated distributions or published baselines"),
    ("patients.", "simulated patient outcomes"),
)


def tool_definitions():
    return [{"name": "research_calculate", "description": (
        "Run one platform engine on a frozen aggregate JSON file and get a result with an engine receipt. For a trial "
        "attached to a VCR study use vcr_simulate. Methods: "
        + "; ".join("%s (%s)" % (", ".join(name for name in METHODS if name.startswith(prefix)), gloss) for prefix, gloss in FAMILIES)
        + ". Before writing an input file, action=describe with its method returns the input's shape, an example the engine "
        "accepts, its parameters and what it assumes. action=start runs it; status/cancel follow the job; results preserve "
        "input, engine and environment identities. No patient rows or executable input. action=render fills a report "
        "template's {{n:alias.key|f2}} references from machine values into a NEW file."),
        "inputSchema": {"type": "object", "additionalProperties": False, "required": ["action"], "properties": {
            "action": {"type": "string", "enum": ["describe", "start", "status", "cancel", "render"]},
            "method": {"type": "string", "enum": list(METHODS)},
            "inputPath": {"type": "string", "minLength": 1, "maxLength": 2048,
                          "description": "Workspace-relative frozen aggregate JSON in its method's shape (at most 8 MiB); never a patient-level file."},
            "parameters": {"type": "object", "additionalProperties": False, "properties": {
                "maxNodes": {"type": "integer", "minimum": 1, "maximum": 500,
                             "description": "bibliometric.network, required: the graph keeps this many of the most frequent nodes."},
                "yates": {"type": "boolean", "description": "faers.signals: Yates-correct the chi-square (default false)."},
                "correctZeroCells": {"type": "boolean",
                                     "description": "faers.signals, older spelling: true is correction haldane-zero-cell, false none."},
                "correction": {"type": "string", "enum": ["none", "haldane-zero-cell", "haldane-all-cells"],
                               "description": "faers.signals continuity correction (default none: a zero-cell table is not estimable)."}}},
            "requestId": {"type": "string", "minLength": 1, "maxLength": 160},
            "jobId": {"type": "string", "minLength": 1, "maxLength": 160},
            "templatePath": {"type": "string", "minLength": 1, "maxLength": 2048,
                             "description": "render: workspace-relative text template with {{n:alias.key|format}} references; key is a "
                                            "machine value's key (values.pooled_effect); formats raw int f1 f2 f3 pct0 pct1 pct2 thousands months text."},
            "outputPath": {"type": "string", "minLength": 1, "maxLength": 2048,
                           "description": "render: workspace-relative NEW file for the report; an existing file is never overwritten."},
            "calculations": {"type": "object", "maxProperties": 8, "description":
                             "render: alias -> {jobId} of a finished calculation | {versionId} of a result | {resultsPath, receiptPath?} of a "
                             "results JSON and its run_analysis.py receipt. An unresolved reference reads 未计算; typed numbers stay and are checked."},
        }}}]


def _gateway():
    base = os.environ.get("EVIMED_RESULT_GATEWAY_URL", "").strip().rstrip("/")
    parsed = urllib.parse.urlsplit(base)
    if not base:
        raise ResearchCalculateError("result_engine_unavailable", "Deterministic calculation is unavailable in this conversation.")
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ResearchCalculateError("result_gateway_unconfigured", "The deterministic calculation gateway is not configured.")
    try:
        settings = public_sources._gateway_settings()
    except public_sources.PublicSourceError:
        raise ResearchCalculateError("result_gateway_unconfigured", "The managed calculation credential is unavailable.") from None
    if settings is None:
        raise ResearchCalculateError("result_gateway_unconfigured", "The managed calculation credential is unavailable.")
    return base, settings[1]


def _read_response(response, deadline, limit):
    chunks, total = [], 0
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError()
        # read1 performs one underlying read rather than waiting to fill a big
        # buffer; every streamed body chunk shares the original total deadline.
        sock = getattr(getattr(getattr(response, "fp", None), "raw", None), "_sock", None)
        if sock is not None:
            sock.settimeout(remaining)
        chunk = (getattr(response, "read1", None) or response.read)(min(65536, limit + 1 - total))
        if not chunk:
            break
        total += len(chunk)
        if total > limit:
            raise ResearchCalculateError("result_response_too_large", "Calculation response exceeded the client limit.")
        chunks.append(chunk)
    return b"".join(chunks)


def _workspace_path(value, what):
    if (not isinstance(value, str) or not value or len(value) > 2048 or value.startswith("/") or "\\" in value
            or any(ord(char) < 32 for char in value) or any(part in {"", ".", ".."} for part in value.split("/"))):
        raise ResearchCalculateError("result_input_invalid", "The %s must be a workspace-relative file." % what)
    return value


_ALIAS = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,39}")
_JOB = re.compile(r"replay_[a-f0-9]{64}")
_VERSION = re.compile(r"rv_[a-f0-9]{64}")


def _render_payload(payload):
    """A render request as the gateway reads it: two paths and the calculations its references name."""
    if set(payload) != {"templatePath", "outputPath", "calculations"}:
        raise ResearchCalculateError("result_input_invalid", "Render takes templatePath, outputPath and calculations.")
    templates = _workspace_path(payload["templatePath"], "template")
    outputs = _workspace_path(payload["outputPath"], "output")
    calculations = payload["calculations"]
    if not isinstance(calculations, dict) or not 1 <= len(calculations) <= 8:
        raise ResearchCalculateError("result_input_invalid", "Name one to eight calculations.")
    checked = {}
    for alias, source in calculations.items():
        if not isinstance(alias, str) or not _ALIAS.fullmatch(alias) or not isinstance(source, dict):
            raise ResearchCalculateError("result_input_invalid", "A calculation is an alias and one source.")
        if set(source) == {"jobId"} and isinstance(source["jobId"], str) and _JOB.fullmatch(source["jobId"]):
            checked[alias] = {"jobId": source["jobId"]}
        elif set(source) == {"versionId"} and isinstance(source["versionId"], str) and _VERSION.fullmatch(source["versionId"]):
            checked[alias] = {"versionId": source["versionId"]}
        elif set(source) <= {"resultsPath", "receiptPath"} and "resultsPath" in source:
            checked[alias] = {key: _workspace_path(value, key) for key, value in source.items()}
        else:
            raise ResearchCalculateError("result_input_invalid", "A calculation is a finished job, a result version or a results file.")
    return {"templatePath": templates, "outputPath": outputs, "calculations": checked}


def calculate(arguments, execution_context=None):
    if not isinstance(arguments, dict) or set(arguments) - {"action", "method", "inputPath", "parameters", "requestId", "jobId",
                                                            "templatePath", "outputPath", "calculations"}:
        raise ResearchCalculateError("result_input_invalid", "Unsupported calculation request fields.")
    action = arguments.get("action")
    if action not in {"describe", "start", "status", "cancel", "render"}:
        raise ResearchCalculateError("result_input_invalid", "A calculation action is required.")
    if action == "describe":
        if set(arguments) - {"action", "method"}:
            raise ResearchCalculateError("result_input_invalid", "describe takes a method and nothing else.")
        return describe(arguments.get("method"))
    context = None
    if execution_context is not None:
        try:
            context = validate_context(execution_context)
        except ValueError:
            raise ResearchCalculateError("result_execution_context_invalid", "The calculation turn cannot be identified.") from None
    payload = dict(arguments); payload.pop("action")
    if action == "start":
        if not context:
            raise ResearchCalculateError("result_execution_context_unavailable", "The calculation needs an owned conversation turn.")
        if set(payload) - {"method", "inputPath", "parameters", "requestId"} or payload.get("method") not in METHODS:
            raise ResearchCalculateError("result_input_invalid", "Select an admitted deterministic method.")
        relative = payload.get("inputPath")
        if (not isinstance(relative, str) or not relative or len(relative) > 2048 or relative.startswith("/") or "\\" in relative
                or any(ord(char) < 32 for char in relative) or any(part in {"", ".", ".."} for part in relative.split("/"))):
            raise ResearchCalculateError("result_input_invalid", "The aggregate input must be a workspace-relative file.")
        parameters = payload.setdefault("parameters", {})
        if not isinstance(parameters, dict):
            raise ResearchCalculateError("result_input_invalid", "Calculation parameters must be structured fields.")
        accepted = METHOD_INPUTS[payload["method"]].get("parameters", {})
        if set(parameters) - {*accepted.get("required", ()), *accepted.get("optional", ())}:
            raise ResearchCalculateError("result_input_invalid", "This method does not accept the supplied parameter.")
        # The engine refuses the job without it, and says only that it failed.
        for required in accepted.get("required", ()):
            if required not in parameters:
                raise ResearchCalculateError("result_input_invalid", "%s requires parameters.%s." % (payload["method"], required))
        if "maxNodes" in parameters and (type(parameters["maxNodes"]) is not int or not 1 <= parameters["maxNodes"] <= 500):
            raise ResearchCalculateError("result_input_invalid", "maxNodes must be between 1 and 500.")
        if any(type(parameters[key]) is not bool for key in {"yates", "correctZeroCells"} & set(parameters)):
            raise ResearchCalculateError("result_input_invalid", "Signal options must be booleans.")
        if "correction" in parameters and parameters["correction"] not in ("none", "haldane-zero-cell", "haldane-all-cells"):
            raise ResearchCalculateError("result_input_invalid", "correction is none, haldane-zero-cell or haldane-all-cells.")
        payload.setdefault("requestId", "calculate-" + hashlib.sha256((context["sessionId"] + ":" + context["callId"]).encode()).hexdigest())
        if not isinstance(payload["requestId"], str) or not _ID.fullmatch(payload["requestId"]):
            raise ResearchCalculateError("result_input_invalid", "Invalid calculation request identifier.")
    elif action == "render":
        if not context:
            raise ResearchCalculateError("result_execution_context_unavailable", "Rendering needs an owned conversation turn.")
        payload = _render_payload(payload)
    elif set(payload) != {"jobId"} or not isinstance(payload.get("jobId"), str) or not _ID.fullmatch(payload["jobId"]):
        raise ResearchCalculateError("result_input_invalid", "status and cancel take jobId alone, the id the start answer returned (data.id); any other field, method included, is refused.")
    base, token = _gateway()
    headers = {"authorization": "Bearer " + token, "content-type": "application/json", "accept": "application/json"}
    if context:
        headers["X-EviMed-Execution-Context"] = json.dumps(context, separators=(",", ":"))
    request = urllib.request.Request(base + "/" + action, data=json.dumps(payload, ensure_ascii=False).encode(), headers=headers, method="POST")
    deadline = time.monotonic() + TIMEOUT_SECONDS
    try:
        with _OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:
            body = _read_response(response, deadline, MAX_RESPONSE_BYTES)
    except urllib.error.HTTPError as error:
        code = "result_gateway_error"
        try:
            detail = json.loads(_read_response(error, deadline, 65536))
            reported = detail.get("code") if isinstance(detail, dict) else None
            if isinstance(reported, str) and re.fullmatch(r"(?:result|replay)_[a-z0-9_]{1,80}", reported):
                code = reported
        except (ValueError, TimeoutError, OSError, ResearchCalculateError):
            pass
        raise ResearchCalculateError(code, "The calculation gateway refused the request.", error.code in {429, 502, 503, 504}) from None
    except (TimeoutError, urllib.error.URLError, OSError):
        # A lost response is not proof a job stopped. The stable requestId lets
        # the gateway resolve the same admission rather than compute twice.
        raise ResearchCalculateError("result_gateway_unreachable", "Calculation response is unavailable; inspect the same request before starting another.", True) from None
    try:
        parsed = json.loads(body)
        data = parsed.get("data") if isinstance(parsed, dict) else None
        if not isinstance(data, dict) or not isinstance(data.get("id"), str) or not isinstance(data.get("state"), str):
            raise ValueError()
    except (ValueError, UnicodeDecodeError):
        raise ResearchCalculateError("result_response_invalid", "Calculation response did not identify an owned job.") from None
    state = data["state"]
    if action == "render":
        notes = []
        if data.get("unresolved"):
            notes.append("Some references named no value; the report reads 未计算 there. Check the alias and key against the calculation's machine values.")
        if data.get("unbound"):
            notes.append("Some numbers the template typed match no calculation value; they stay in the report and are listed as unverified.")
        return {"status": "success", "summary": "The report was rendered from the calculations' values.", "data": data,
                **({"warnings": notes} if notes else {})}
    next_actions = ["Read the named failure and continue from preserved work."]
    reported = data.get("error") if isinstance(data.get("error"), dict) else {}
    refusal = REFUSAL_REASONS.get(reported.get("code")) if isinstance(reported.get("code"), str) else None
    if state == "failed" and refusal:
        # The executor declined this calculation and said why: that, not the input's shape, is what to correct.
        next_actions.append("Correct that one input and start the calculation again; every other result is unaffected.")
    elif state == "failed" and reported.get("code") in ("replay_input_invalid", "replay_input_too_large", "result_recipe_invalid"):
        next_actions.append("The executor reported an input refusal: compare the input file with the shape "
                            "action=describe gives for its method and correct only the named input issue before starting "
                            "another calculation.")
    elif state == "failed":
        next_actions.append("This execution failure does not identify a bad input parameter. Do not guess missing keys "
                            "or retry automatically. Preserve this job and its input, report the execution failure, "
                            "and retry only after the service issue is resolved or a specific input refusal is reported.")
    warned = {"failed", "canceled", "timed_out", "ownership_unknown"}
    return {"status": "warning" if state in warned else "success",
            "summary": "Deterministic calculation is " + state + ".", "data": data,
            **({"warnings": [*([refusal] if state == "failed" and refusal else []),
                             "The selected calculation has no usable new result; prior results remain available."],
                "next_actions": next_actions} if state in warned else {})}
