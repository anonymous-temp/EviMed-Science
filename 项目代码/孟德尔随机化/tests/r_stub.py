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

JSONLITE_STUB_R = r'''
# ---------------- jsonlite (just what the templates write) ----------------
.json_scalar <- function(x) {
    if (length(x) == 0L || is.na(x)) return("null")
    if (is.logical(x)) return(if (x) "true" else "false")
    if (is.numeric(x)) return(format(x, digits = 15, scientific = FALSE, trim = TRUE))
    paste0('"', gsub('"', '\\\\"', gsub("\\\\", "\\\\\\\\", as.character(x))), '"')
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
'''

# A script that needs only jsonlite: the package where the host has it (the engine image), the stand-in where it
# does not (a CI runner ships R without it). Such a test runs in both places and is skipped in neither.
JSONLITE_OR_STAND_IN = (
    'if (requireNamespace("jsonlite", quietly = TRUE)) {\nlibrary(jsonlite)\n} else {\n' + JSONLITE_STUB_R + '\n}\n'
)

STUB_R = JSONLITE_STUB_R + r'''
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
    # TwoSampleMR::format_data fills a missing sample size from the case and control counts (measured in the
    # engine image, TwoSampleMR 0.7.9, 2026-12-11: a binary outcome with counts and no samplesize column reached
    # directionality_test with a sample size). A stand-in that did not would decline what the package computes.
    counts <- paste0(c("ncase.", "ncontrol."), type)
    if (all(counts %in% names(out))) {
        size <- paste0("samplesize.", type)
        fill <- is.na(out[[size]]) & !is.na(out[[counts[1]]]) & !is.na(out[[counts[2]]])
        out[[size]][fill] <- out[[counts[1]]][fill] + out[[counts[2]]][fill]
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
# ---------------- MRPRESSO::mr_presso (the shape of the package's own result) ----------------
# MRPRESSO 1.0 returns list(`Main MR results`, `MR-PRESSO results`):
#   `Main MR results`    a data.frame with the columns "MR Analysis", "Causal Estimate", "Sd", "T-stat",
#                        "P-value" and the rows "Raw" and "Outlier-corrected" (all NA when no outlier is
#                        significant);
#   `MR-PRESSO results`  list(`Global Test` = list(RSSobs, Pvalue), `Outlier Test` = data.frame(RSSobs, Pvalue),
#                        `Distortion Test` = list(`Outliers Indices`, `Distortion Coefficient`, Pvalue)); the
#                        last two exist only when the global test is significant; `Outliers Indices` is the
#                        string "No significant outliers" (or "All SNPs considered as outliers") when no (or
#                        every) variant is flagged; a p value below 1 / NbDistribution is the string "<0.001".
# The numbers are a leave-one-out residual approximation of the package's simulation, not its algorithm: the
# stand-in is an oracle for the shape the template reads, not for MR-PRESSO's numerics.
.presso_slope <- function(x, y) {
    fit <- summary(lm(y ~ -1 + x))$coef
    list(b = fit[1, 1], sd = fit[1, 2], t = fit[1, 3], p = fit[1, 4])
}
.presso_format_p <- function(p, draws) if (p < 1 / draws) paste0("<", format(1 / draws, scientific = FALSE)) else p
.stub_mr_presso <- function(BetaOutcome, BetaExposure, SdOutcome, SdExposure, data, OUTLIERtest = FALSE,
        DISTORTIONtest = FALSE, SignifThreshold = 0.05, NbDistribution = 1000, seed = NULL, ...) {
    n <- nrow(data)
    if (n <= 3L) stop("MR-PRESSO needs more variants than parameters + 2")
    y <- data[[BetaOutcome]] / data[[SdOutcome]]; x <- data[[BetaExposure]] / data[[SdOutcome]]
    raw <- .presso_slope(x, y)
    z <- vapply(seq_len(n), function(i) {
        fit <- .presso_slope(x[-i], y[-i])
        (y[i] - x[i] * fit$b) / sqrt(1 + x[i]^2 * fit$sd^2)
    }, numeric(1))
    global_p <- pchisq(sum(z^2), n, lower.tail = FALSE)
    results <- list(`Global Test` = list(RSSobs = sum(z^2), Pvalue = .presso_format_p(global_p, NbDistribution)))
    corrected <- list(b = NA_real_, sd = NA_real_, t = NA_real_, p = NA_real_)
    if (global_p < SignifThreshold) {
        outlier_p <- pmin(1, n * 2 * pnorm(-abs(z)))
        results[["Outlier Test"]] <- data.frame(RSSobs = z^2, Pvalue = outlier_p)
        flagged <- which(outlier_p < SignifThreshold)
        indices <- if (length(flagged) == 0L) "No significant outliers"
            else if (length(flagged) == n) "All SNPs considered as outliers" else flagged
        distortion <- list(`Outliers Indices` = indices, `Distortion Coefficient` = NA_real_, Pvalue = NA_real_)
        if (is.numeric(indices)) {
            corrected <- .presso_slope(x[-indices], y[-indices])
            distortion$`Distortion Coefficient` <- 100 * abs((raw$b - corrected$b) / corrected$b)
            distortion$Pvalue <- 0.5   # the package simulates this one; any probability serves the shape
        }
        results[["Distortion Test"]] <- distortion
    }
    main <- data.frame(c("Raw", "Outlier-corrected"), c(raw$b, corrected$b), c(raw$sd, corrected$sd),
        c(raw$t, corrected$t), c(raw$p, corrected$p), stringsAsFactors = FALSE)
    names(main) <- c("MR Analysis", "Causal Estimate", "Sd", "T-stat", "P-value")
    list(`Main MR results` = main, `MR-PRESSO results` = results)
}
# Only MRPRESSO is installed in the stand-in's world; `pkg::name` finds its function there and every other
# package through the real `::`.
.stub_namespaces <- list(MRPRESSO = list(mr_presso = .stub_mr_presso))
.base_requireNamespace <- requireNamespace
requireNamespace <- function(package, ..., quietly = FALSE) {
    isTRUE(package %in% names(.stub_namespaces)) || .base_requireNamespace(package, ..., quietly = quietly)
}
`::` <- function(pkg, name) {
    pkg <- as.character(substitute(pkg)); name <- as.character(substitute(name))
    if (pkg %in% names(.stub_namespaces)) return(.stub_namespaces[[pkg]][[name]])
    getExportedValue(pkg, name)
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
