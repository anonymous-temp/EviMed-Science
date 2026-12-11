"""A base-R stand-in for TwoSampleMR and jsonlite, so the shipped R templates can be executed.

TwoSampleMR, ieugwasr, jsonlite, MRPRESSO and ggplot2 are not installed on every
test host (and OpenGWAS is never reachable from one). The templates in
``r_scripts/templates.py`` are the engine's own code: instrument selection,
harmonisation bookkeeping, the interval and I2GX columns, the per-method instrument
floors, the Steiger gate, the Z-score block and the summary. They run here against
re-implementations of the *estimators* written from their published definitions
(IVW: weighted regression through the origin with the residual standard error
floored at 1, Bowden 2015 MR-Egger, Bowden 2016 weighted median, Wald 1940), with
the p values on the distributions TwoSampleMR uses (normal for IVW, Wald ratio and
weighted median; t with k-2 degrees of freedom for MR-Egger, k-1 for the modes).
The stubs are oracles for what the templates do with an estimator's output; they
do not stand in for TwoSampleMR's own numerics, which a host with the package
checks through ``tests/test_direction_and_outliers.py`` and friends.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

import pytest

requires_r = pytest.mark.skipif(shutil.which("Rscript") is None, reason="Rscript is unavailable")

LIBRARY_LINES = "library(TwoSampleMR)\nlibrary(ieugwasr)\nlibrary(jsonlite)\n"

STUB_R = r'''
# ---------------- jsonlite (just what the templates write) ----------------
.json_scalar <- function(x) {
    if (length(x) == 0L || is.na(x)) return("null")
    if (is.logical(x)) return(if (x) "true" else "false")
    if (is.numeric(x)) return(format(x, digits = 15, scientific = FALSE, trim = TRUE))
    paste0('"', gsub('"', '\\"', gsub("\\\\", "\\\\\\\\", as.character(x))), '"')
}
toJSON <- function(x, auto_unbox = TRUE, null = "null", pretty = FALSE, ...) {
    if (is.null(x)) return("null")
    if (is.list(x) && !is.null(names(x))) {
        parts <- vapply(names(x), function(n) paste0('"', n, '":', toJSON(x[[n]])), character(1))
        return(paste0("{", paste(parts, collapse = ","), "}"))
    }
    if (is.list(x)) return(paste0("[", paste(vapply(x, toJSON, character(1)), collapse = ","), "]"))
    if (length(x) == 1L && !inherits(x, "AsIs")) return(.json_scalar(x))
    paste0("[", paste(vapply(seq_along(x), function(i) .json_scalar(x[i]), character(1)), collapse = ","), "]")
}
fromJSON <- function(txt, ...) stop("fromJSON is not stubbed")

# ---------------- ieugwasr / TwoSampleMR data plumbing ----------------
columns_seen_by_format_data <- list()
format_data <- function(dat, type = "exposure", snp_col = "SNP", beta_col = "beta", se_col = "se",
        effect_allele_col = "effect_allele", other_allele_col = "other_allele", eaf_col = "eaf",
        pval_col = "pval", samplesize_col = NULL, gene_col = NULL, chr_col = NULL, pos_col = NULL, ...) {
    columns_seen_by_format_data[[type]] <<- names(dat)
    pick <- function(col) if (!is.null(col) && nzchar(col) && col %in% names(dat)) dat[[col]] else rep(NA, nrow(dat))
    out <- data.frame(SNP = dat[[snp_col]], stringsAsFactors = FALSE)
    out[[paste0("beta.", type)]] <- as.numeric(pick(beta_col))
    out[[paste0("se.", type)]] <- as.numeric(pick(se_col))
    out[[paste0("effect_allele.", type)]] <- as.character(pick(effect_allele_col))
    out[[paste0("other_allele.", type)]] <- as.character(pick(other_allele_col))
    out[[paste0("eaf.", type)]] <- as.numeric(pick(eaf_col))
    out[[paste0("pval.", type)]] <- as.numeric(pick(pval_col))
    out[[paste0("samplesize.", type)]] <- as.numeric(pick(samplesize_col))
    for (extra in c("ncase", "ncontrol", "prevalence")) {
        if (extra %in% names(dat)) out[[paste0(extra, ".", type)]] <- as.numeric(dat[[extra]])
    }
    out[[paste0("id.", type)]] <- rep("id", nrow(out))
    out[[type]] <- rep(type, nrow(out))
    out
}
.complement <- function(a) chartr("ACGT", "TGCA", a)
harmonise_data <- function(exposure_dat, outcome_dat, action = 2) {
    both <- merge(exposure_dat, outcome_dat, by = "SNP")
    n <- nrow(both)
    both$mr_keep <- rep(TRUE, n); both$palindromic <- rep(FALSE, n); both$ambiguous <- rep(FALSE, n)
    for (i in seq_len(n)) {
        ea <- both$effect_allele.exposure[i]; oa <- both$other_allele.exposure[i]
        ea2 <- both$effect_allele.outcome[i]; oa2 <- both$other_allele.outcome[i]
        palin <- identical(.complement(ea), oa)
        both$palindromic[i] <- palin
        flip <- NA
        if (identical(ea, ea2) && identical(oa, oa2)) flip <- FALSE
        else if (identical(ea, oa2) && identical(oa, ea2)) flip <- TRUE
        else if (!palin && identical(ea, .complement(ea2)) && identical(oa, .complement(oa2))) flip <- FALSE
        else if (!palin && identical(ea, .complement(oa2)) && identical(oa, .complement(ea2))) flip <- TRUE
        if (palin) {
            fx <- both$eaf.exposure[i]; fy <- both$eaf.outcome[i]
            if (is.na(fx) || is.na(fy) || abs(fx - 0.5) < 0.08 || abs(fy - 0.5) < 0.08) {
                both$ambiguous[i] <- TRUE; both$mr_keep[i] <- FALSE; next
            }
            flip <- (fx > 0.5) != (fy > 0.5)
            if (!identical(ea, ea2)) flip <- !flip
        }
        if (is.na(flip)) { both$mr_keep[i] <- FALSE; next }
        if (flip) {
            both$beta.outcome[i] <- -both$beta.outcome[i]
            both$eaf.outcome[i] <- 1 - both$eaf.outcome[i]
        }
    }
    both
}

# ---------------- estimators (published definitions) ----------------
.ivw_fit <- function(bx, by, sx, sy) {
    fit <- summary(lm(by ~ -1 + bx, weights = 1 / sy^2))
    b <- fit$coef["bx", "Estimate"]
    se <- fit$coef["bx", "Std. Error"] / min(1, fit$sigma)
    list(b = b, se = se, Q = fit$sigma^2 * (length(bx) - 1))
}
.egger_fit <- function(bx, by, sx, sy) {
    s <- sign(bx); s[s == 0] <- 1
    fit <- summary(lm((by * s) ~ abs(bx), weights = 1 / sy^2))
    sigma <- min(1, fit$sigma)
    list(b = fit$coef[2, 1], se = fit$coef[2, 2] / sigma, int = fit$coef[1, 1], int_se = fit$coef[1, 2] / sigma,
         Q = fit$sigma^2 * (length(bx) - 2))
}
.weighted_median <- function(bx, by, sx, sy) {
    b_iv <- by / bx; w <- 1 / (sy / abs(bx))^2
    o <- order(b_iv); b <- b_iv[o]; w <- w[o] / sum(w); cs <- cumsum(w) - 0.5 * w
    below <- max(which(cs < 0.5))
    b[below] + (b[below + 1] - b[below]) * (0.5 - cs[below]) / (cs[below + 1] - cs[below])
}
mr <- function(dat, ...) {
    x <- dat[dat$mr_keep %in% TRUE, ]
    k <- nrow(x)
    bx <- x$beta.exposure; by <- x$beta.outcome; sx <- x$se.exposure; sy <- x$se.outcome
    rows <- list()
    add <- function(method, nsnp, b, se, pval) rows[[length(rows) + 1L]] <<- data.frame(
        id.exposure = x$id.exposure[1], id.outcome = x$id.outcome[1], outcome = x$outcome[1],
        exposure = x$exposure[1], method = method, nsnp = nsnp, b = b, se = se, pval = pval,
        stringsAsFactors = FALSE)
    if (k == 1L) {
        b <- by / bx; se <- sy / abs(bx)
        add("Wald ratio", 1L, b, se, 2 * pnorm(abs(b / se), lower.tail = FALSE))
    }
    if (k >= 2L) {
        f <- .ivw_fit(bx, by, sx, sy)
        add("Inverse variance weighted", k, f$b, f$se, 2 * pnorm(abs(f$b / f$se), lower.tail = FALSE))
    }
    if (k >= 3L) {
        e <- .egger_fit(bx, by, sx, sy)
        add("MR Egger", k, e$b, e$se, 2 * pt(abs(e$b / e$se), k - 2, lower.tail = FALSE))
        f <- .ivw_fit(bx, by, sx, sy)
        wm <- .weighted_median(bx, by, sx, sy)
        add("Weighted median", k, wm, f$se * 1.1, 2 * pnorm(abs(wm / (f$se * 1.1)), lower.tail = FALSE))
        for (mode in c("Simple mode", "Weighted mode")) {
            add(mode, k, f$b, f$se * 1.2, 2 * pt(abs(f$b / (f$se * 1.2)), k - 1, lower.tail = FALSE))
        }
    }
    do.call(rbind, rows)
}
mr_heterogeneity <- function(dat, method_list = NULL) {
    x <- dat[dat$mr_keep %in% TRUE, ]; k <- nrow(x)
    f <- .ivw_fit(x$beta.exposure, x$beta.outcome, x$se.exposure, x$se.outcome)
    out <- data.frame(method = "Inverse variance weighted", Q = f$Q, Q_df = k - 1L,
        Q_pval = pchisq(f$Q, k - 1L, lower.tail = FALSE), stringsAsFactors = FALSE)
    if (is.null(method_list) && k >= 3L) {
        e <- .egger_fit(x$beta.exposure, x$beta.outcome, x$se.exposure, x$se.outcome)
        out <- rbind(out, data.frame(method = "MR Egger", Q = e$Q, Q_df = k - 2L,
            Q_pval = pchisq(e$Q, k - 2L, lower.tail = FALSE), stringsAsFactors = FALSE))
    }
    out
}
mr_pleiotropy_test <- function(dat) {
    x <- dat[dat$mr_keep %in% TRUE, ]; k <- nrow(x)
    e <- .egger_fit(x$beta.exposure, x$beta.outcome, x$se.exposure, x$se.outcome)
    data.frame(egger_intercept = e$int, se = e$int_se, pval = 2 * pt(abs(e$int / e$int_se), k - 2, lower.tail = FALSE))
}
steiger_units_seen <- list()
directionality_test <- function(dat) {
    steiger_units_seen <<- list(exposure = dat$units.exposure[1], outcome = dat$units.outcome[1])
    data.frame(correct_causal_direction = TRUE, steiger_pval = 0.01, snp_r2.exposure = 0.02, snp_r2.outcome = 0.001)
}
mr_singlesnp <- function(dat) stop("plots are not stubbed")
mr_scatter_plot <- mr_forest_plot <- mr_funnel_plot <- mr_leaveoneout_plot <- function(...) stop("plots are not stubbed")
mr_leaveoneout <- function(dat) stop("plots are not stubbed")
'''


def render(script: str) -> str:
    """The template with the base-R stand-ins in place of the three package loads."""
    assert LIBRARY_LINES in script, "the template does not start with the three library() lines"
    return script.replace(LIBRARY_LINES, STUB_R, 1)


def run_template(script: str, directory: Path, *, setup: str = "", timeout: int = 120) -> subprocess.CompletedProcess:
    """Run a rendered template against the stubs; ``setup`` is R code that runs after the stubs
    (for example the instrument and outcome data frames ``extract_instruments`` returns)."""
    directory.mkdir(parents=True, exist_ok=True)
    stubbed = render(script).replace("output_dir <- ", setup + "\noutput_dir <- ", 1) if setup else render(script)
    path = directory / "run.R"
    path.write_text(stubbed, encoding="utf-8")
    return subprocess.run(
        ["Rscript", "--vanilla", str(path)], capture_output=True, text=True, timeout=timeout,
        cwd=str(directory), env={"PATH": "/usr/bin:/bin", "HOME": str(directory)},
    )


def r_frame(columns: dict[str, list]) -> str:
    """An R ``data.frame(...)`` literal for a dict of equal-length columns."""
    def literal(value):
        if value is None:
            return "NA"
        if isinstance(value, bool):
            return "TRUE" if value else "FALSE"
        if isinstance(value, (int, float)):
            return repr(float(value)) if isinstance(value, float) else str(value)
        return json.dumps(str(value))
    parts = [f"{name} = c({', '.join(literal(v) for v in values)})" for name, values in columns.items()]
    return "data.frame(" + ", ".join(parts) + ", stringsAsFactors = FALSE)"
