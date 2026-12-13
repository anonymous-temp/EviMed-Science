# [IN] None
# [OUT] R script template strings
# [POS] r_scripts/templates.py - R script templates
"""R script templates for MR analysis."""

from mr_agent.tools.mr_executor import _STAGE_TIMEOUT_SEC

# --- Failure classification, shared by every template that reaches OpenGWAS ---

# A refused JWT and an empty result set used to be the same artifact: every
# per-threshold tryCatch only cat()'d its message, so a 401 fell through to
# "Insufficient instrumental variables (< 3)" and quit(status = 0). The job then
# told the researcher to rewrite the question when the token had expired.
_ERROR_HANDLING_BLOCK = """
mr_fail <- function(code, message) {{
    result <- list(error = message, code = code)
    write(toJSON(result, auto_unbox=TRUE), file.path(output_dir, "mr_error.json"))
    quit(status = 3, save = "no")
}}

classify_source_failure <- function(message) {{
    lowered <- tolower(paste(as.character(message), collapse = " "))
    if (grepl("401|403|unauthori|forbidden|jwt|expired|not authenticated|invalid token|no token|authentication", lowered)) {{
        return("opengwas_auth_failed")
    }}
    if (grepl("429|rate limit|too many requests|quota|credit", lowered)) {{
        return("opengwas_rate_limited")
    }}
    if (grepl("timed? ?out|could not resolve|connection|refused|unreachable|502|503|504|bad gateway|service unavailable|server error", lowered)) {{
        return("opengwas_unavailable")
    }}
    return("")
}}

# Fails now when the message names a source problem; returns the message
# otherwise so the caller can decide whether an empty result is legitimate.
guard_source_failure <- function(stage, message) {{
    code <- classify_source_failure(message)
    if (nzchar(code)) {{
        mr_fail(code, sprintf("%s: %s", stage, paste(as.character(message), collapse = " ")))
    }}
    invisible(as.character(message))
}}

# For a stage that already has its own code worth keeping (LD clumping), only a
# refused credential is worth overriding it: the stage name is right, the cause
# is not something the researcher can fix by changing the analysis.
guard_auth_failure <- function(stage, message) {{
    if (identical(classify_source_failure(message), "opengwas_auth_failed")) {{
        mr_fail("opengwas_auth_failed",
            sprintf("%s: %s", stage, paste(as.character(message), collapse = " ")))
    }}
    invisible(as.character(message))
}}

last_extraction_error <- ""
"""

# --- Skip tracking, shared by every optional analysis ---

# An analysis that could not run and one that ran and found nothing look
# identical downstream unless the difference is recorded. That is how the
# contamination-mixture step went unnoticed: it guarded on a package named
# MRConMix, which exists nowhere, so requireNamespace() was always FALSE, the
# block never ran in any environment, and every report still read as complete.
_SKIP_TRACKING_BLOCK = """
sensitivity_skipped <- character(0)
note_skip <- function(name, reason) {{
    sensitivity_skipped <<- c(sensitivity_skipped, paste0(name, ": ", reason))
    cat(sprintf("%s skipped: %s\\n", name, reason))
}}
stage_seconds <- c(""" + ", ".join(f"{key}={value:g}" for key, value in _STAGE_TIMEOUT_SEC.items()) + """)
timed_out_stages <- character(0)
optional_stage <- function(name, expr, on_failure=NULL) {{
    seconds <- stage_seconds[[name]]
    start <- proc.time()[["elapsed"]]
    # R checks limits at interrupt points. Sleep and native code can return
    # without an interrupt, so check elapsed time before accepting a result.
    setTimeLimit(elapsed=seconds, transient=TRUE)
    value <- tryCatch(force(expr), error=function(e) e,
                      finally=setTimeLimit(cpu=Inf, elapsed=Inf, transient=FALSE))
    failed <- inherits(value, "error")
    expired <- proc.time()[["elapsed"]] - start >= seconds ||
        (failed && grepl("elapsed time limit", conditionMessage(value), fixed=TRUE))
    if (expired || failed) {{
        if (expired) timed_out_stages <<- c(timed_out_stages, name)
        reason <- if (expired) sprintf("not finished within %g s", seconds) else conditionMessage(value)
        note_skip(name, reason)
        if (!is.null(on_failure)) on_failure(reason, expired)
        return(invisible(NULL))
    }}
    invisible(value)
}}
"""

# --- How many instruments each estimator needs ---

# TwoSampleMR::mr() returns a Wald ratio for one instrument, the inverse-variance
# weighted estimate from two, and MR-Egger, the weighted median and the modes
# from three (each returns NA below that, and mr() drops the NA rows).
# mr_heterogeneity() needs two; MR-PRESSO stops below four (it requires more
# variants than parameters + 2); contamination mixture needs five. Fewer
# instruments than a method needs decline that method with its reason; they do
# not decline the pair (an instrument count of one or two used to stop the whole
# job with "Insufficient harmonized SNPs (< 3)").
METHOD_MINIMUM_INSTRUMENTS = {
    "inverse_variance_weighted": 2,
    "heterogeneity": 2,
    "mr_egger": 3,
    "egger_intercept": 3,
    "weighted_median": 3,
    "simple_mode": 3,
    "weighted_mode": 3,
    "radial_mr": 3,
    "mr_presso": 4,
    "contamination_mixture": 5,
}

_INSTRUMENT_FLOOR_BLOCK = (
    "\nmethod_minimum <- c("
    + ", ".join(f"{name} = {count}L" for name, count in METHOD_MINIMUM_INSTRUMENTS.items())
    + ")"
    + """
declined_methods <- character(0)
# Records, once, every method this many instruments cannot support.
decline_below_minimum <- function(k) {{
    for (name in names(method_minimum)) {{
        if (k < method_minimum[[name]]) {{
            declined_methods <<- c(declined_methods, name)
            note_skip(name, sprintf("needs at least %d instruments, have %d", method_minimum[[name]], k))
        }}
    }}
}}
runs <- function(name) !(name %in% declined_methods)
"""
)

# --- Interval on the distribution that carries each estimator's p value ---

# A reader checks the interval against the p value. TwoSampleMR gives the
# MR-Egger slope a t distribution on k - 2 degrees of freedom and the simple and
# weighted modes one on k - 1 (mr_egger_regression, mr_simple_mode,
# mr_weighted_mode); the inverse-variance weighted, Wald ratio and weighted
# median p values use the normal. b +/- 1.96 se is therefore the wrong interval
# for the first two groups: with three variants, MR-Egger b = 0.6, se = 0.2 has
# p = 0.205 and the t interval -1.94 to 3.14, where 1.96 gave 0.21 to 0.99.
# Written once here, as beta-scale columns; every writer reads these columns.
# A method this table does not name gets no interval rather than a guessed one.
_INTERVAL_BLOCK = """
interval_normal_methods <- c("Inverse variance weighted",
    "Inverse variance weighted (multiplicative random effects)",
    "Inverse variance weighted (fixed effects)", "Weighted median",
    "Simple median", "Penalised weighted median", "Maximum likelihood")
interval_mode_methods <- c("Simple mode", "Weighted mode", "Simple mode (NOME)", "Weighted mode (NOME)")
interval_basis <- function(method, nsnp) {{
    if (identical(method, "MR Egger")) return(list(dist = "t", df = nsnp - 2))
    if (method %in% interval_mode_methods) return(list(dist = "t", df = nsnp - 1))
    if (method %in% interval_normal_methods || grepl("^Wald ratio", method)) {{
        return(list(dist = "z", df = NA_real_))
    }}
    list(dist = "unknown", df = NA_real_)
}}
add_intervals <- function(res) {{
    res$ci_dist <- rep("unknown", nrow(res))
    res$ci_df <- rep(NA_real_, nrow(res))
    res$lo_ci <- rep(NA_real_, nrow(res))
    res$up_ci <- rep(NA_real_, nrow(res))
    for (i in seq_len(nrow(res))) {{
        basis <- interval_basis(as.character(res$method[i]), res$nsnp[i])
        quantile_95 <- if (basis$dist == "t" && basis$df >= 1) {{
            qt(0.975, basis$df)
        }} else if (basis$dist == "z") {{
            qnorm(0.975)
        }} else NA_real_
        if (is.na(quantile_95)) next
        res$ci_dist[i] <- basis$dist
        res$ci_df[i] <- basis$df
        res$lo_ci[i] <- res$b[i] - quantile_95 * res$se[i]
        res$up_ci[i] <- res$b[i] + quantile_95 * res$se[i]
    }}
    res
}}
"""

# --- I2GX: whether the no-measurement-error assumption of MR-Egger holds ---

# Bowden, Del Greco, Minelli, Davey Smith, Sheehan, Thompson (2016) Int J
# Epidemiol 45:1961-1974: I2GX = (Q_GX - (K - 1)) / Q_GX, with Q_GX the
# inverse-variance weighted heterogeneity of the K SNP-exposure estimates
# (oriented to be positive), floored at 0. Below 0.9 the MR-Egger slope is
# diluted toward the null and the intercept is unreliable.
_ISQ_BLOCK = """
isq_gx <- function(beta_exposure, se_exposure) {{
    k <- length(beta_exposure)
    weight <- 1 / se_exposure^2
    centre <- sum(abs(beta_exposure) * weight) / sum(weight)
    q <- sum(weight * (abs(beta_exposure) - centre)^2)
    if (!is.finite(q) || q <= 0) return(NA_real_)
    max(0, (q - (k - 1)) / q)
}}
"""

# --- Optional sensitivity analyses, shared by the local templates ---

_SENSITIVITY_BLOCK = """
# --- Radial MR ---
optional_stage("radial_mr", {{
    if (!runs("radial_mr")) {{
        # declined above, with its reason
    }} else if (!requireNamespace("RadialMR", quietly = TRUE)) {{
        note_skip("radial_mr", "RadialMR package not installed")
    }} else {{
        radial_dat <- RadialMR::format_radial(
            dat$beta.exposure, dat$beta.outcome,
            dat$se.exposure, dat$se.outcome, dat$SNP)
        radial_res <- RadialMR::ivw_radial(radial_dat, alpha = 0.05)
        radial_df <- data.frame(
            global_q_pval = pchisq(radial_res$qstatistic, radial_res$df,
                lower.tail = FALSE),
            n_outliers = if (is.data.frame(radial_res$outliers)) {{
                nrow(radial_res$outliers)
            }} else if (identical(radial_res$outliers, "No significant outliers")) {{
                0L
            }} else {{
                NA_integer_
            }})
        write.csv(radial_df, file.path(output_dir, "radial.csv"),
            row.names=FALSE)
    }}
}})

# --- Contamination mixture ---
# The method is MendelianRandomization::mr_conmix, reached through an MRInput
# object rather than loose vectors.
optional_stage("contamination_mixture", {{
    if (!runs("contamination_mixture")) {{
        # declined above, with its reason
    }} else if (!requireNamespace("MendelianRandomization", quietly = TRUE)) {{
        note_skip("contamination_mixture",
            "MendelianRandomization package not installed")
    }} else {{
        conmix_res <- MendelianRandomization::mr_conmix(
            MendelianRandomization::mr_input(
                bx = dat$beta.exposure, bxse = dat$se.exposure,
                by = dat$beta.outcome, byse = dat$se.outcome))
        # A multimodal likelihood yields one interval per mode. Report the outer
        # bounds and how many there were, rather than keeping the first and
        # presenting a multimodal result as a single interval.
        conmix_df <- data.frame(
            estimate = conmix_res@Estimate,
            ci_lower = min(conmix_res@CILower),
            ci_upper = max(conmix_res@CIUpper),
            n_intervals = length(conmix_res@CILower),
            pval = conmix_res@Pvalue)
        write.csv(conmix_df, file.path(output_dir, "conmix.csv"),
            row.names=FALSE)
    }}
}})
"""

# --- Steiger directionality and MR-PRESSO, shared by every template ---

# directionality_test() approximates each variant's r² from its p-value and
# sample size, treating both traits as quantitative. An open GWAS Catalog file
# with no per-variant sample size made it fail inside mr_steiger ("replacement
# has length zero") and the report said nothing about direction; the input a
# test lacks is now written as the reason it was not computed.
#
# Single-exposure MR-PRESSO 1.0 (rondolab/MR-PRESSO, R/mr_presso.R).
# Retire this specialization when upstream passes the numerical and timing
# probes in test_vector_presso.py within the optional stage budget.
_PRESSO_BLOCK = """
presso_loo <- function(x, y, w) {{
    xy <- w * x * y
    xx <- w * x^2
    (sum(xy) - xy) / (sum(xx) - xx)
}}

presso_bound <- function(p, resolution) {{
    if (isTRUE(p == 0)) paste0("<", resolution) else p
}}

presso_distortion <- function(x, y, w, flagged, raw, corrected, draws, chunk) {{
    # Upstream getRandomBias prepends the outliers, samples the remainder
    # independently with replacement, then keeps only the first n - k rows.
    # This odd truncation can even leave ONLY outliers in the simulated fit.
    pool <- setdiff(seq_along(x), flagged)
    fixed <- flagged[seq_len(min(length(pool), length(flagged)))]
    count <- length(pool) - length(fixed)
    xy <- w * x * y
    xx <- w * x^2
    fixed_xy <- sum(xy[fixed])
    fixed_xx <- sum(xx[fixed])
    bias <- (raw - corrected) / abs(corrected)
    hits <- 0
    for (start in seq.int(1L, draws, by=chunk)) {{
        m <- min(chunk, draws - start + 1L)
        if (count > 0L) {{
            # The first element of each fresh permutation is uniform. Avoid
            # generating discarded elements (same law, different RNG stream).
            idx <- pool[sample.int(length(pool), count * m, replace=TRUE)]
            b <- (fixed_xy + colSums(matrix(xy[idx], count))) /
                 (fixed_xx + colSums(matrix(xx[idx], count)))
        }} else {{
            b <- rep(fixed_xy / fixed_xx, m)
        }}
        hits <- hits + sum(abs((raw - b) / abs(b)) > abs(bias))
    }}
    list(`Outliers Indices`=flagged, `Distortion Coefficient`=100 * bias,
         Pvalue=presso_bound(hits / draws, 1 / draws))
}}

presso_single <- function(data, draws, threshold=0.05) {{
    n <- nrow(data)
    if (n < 4L || n >= draws) stop("MR-PRESSO needs at least four variants and more draws than variants")
    x <- abs(data$beta.exposure)
    y <- data$beta.outcome * sign(data$beta.exposure)
    sx <- data$se.exposure
    sy <- data$se.outcome
    w <- 1 / sy^2
    loo <- presso_loo(x, y, w)
    predicted <- loo * x
    observed <- (y - predicted)^2
    rss <- sum(w * observed)
    if (!is.finite(rss)) stop("Non-finite leave-one-out RSS")
    global_hits <- 0
    hits <- numeric(n)
    # Each column consumes one draw in package order using the script RNG.
    # At 5000 variants a 32-column double matrix takes 1.28 MB.
    chunk <- 32L
    for (start in seq.int(1L, draws, by=chunk)) {{
        m <- min(chunk, draws - start + 1L)
        z <- matrix(rnorm(2L * n * m, c(x, predicted), c(sx, sy)), 2L * n)
        xr <- z[seq_len(n), , drop=FALSE]
        yr <- z[n + seq_len(n), , drop=FALSE]
        xy <- w * xr * yr
        xx <- w * xr^2
        br <- (rep(colSums(xy), each=n) - xy) / (rep(colSums(xx), each=n) - xx)
        global_hits <- global_hits + sum(colSums(w * (yr - br * xr)^2) > rss)
        # Only the global test refits on the random exposures.
        hits <- hits + rowSums((yr - loo * xr)^2 > observed)
    }}
    p <- global_hits / draws
    tests <- list(`Global Test`=list(RSSobs=rss, Pvalue=presso_bound(p, 1 / draws)))
    raw <- summary(lm(y ~ -1 + x, weights=w))$coefficients[1, ]
    corrected <- rep(NA_real_, 4L)
    if (p < threshold) {{
        adj <- pmin(1, hits / draws * n)
        # Upstream uses inclusive <= for variants, strict < for the global test.
        flagged <- which(adj <= threshold)
        tests$`Outlier Test` <- data.frame(RSSobs=observed,
            Pvalue=replace(adj, adj == 0, paste0("<", n / draws)), row.names=row.names(data))
        if (length(flagged) > 0L && length(flagged) < n) {{
            corrected <- summary(lm(y ~ -1 + x, weights=w, subset=-flagged))$coefficients[1, ]
            distortion <- presso_distortion(x, y, w, flagged, raw[[1]], corrected[[1]], draws, chunk)
        }} else {{
            label <- if (length(flagged)) "All SNPs considered as outliers" else "No significant outliers"
            distortion <- list(`Outliers Indices`=label, `Distortion Coefficient`=NA, Pvalue=NA)
        }}
        tests$`Distortion Test` <- distortion
    }}
    main <- data.frame("beta.exposure", c("Raw", "Outlier-corrected"), rbind(raw, corrected),
                       row.names=NULL)
    names(main) <- c("Exposure", "MR Analysis", "Causal Estimate", "Sd", "T-stat", "P-value")
    list(`Main MR results`=main, `MR-PRESSO results`=tests)
}}
"""

# On 1.5 CPUs upstream took ~0.23 s/draw at 30 variants and ~1.5 s
# at 78 (~40 min for 1560 draws, beyond the 900 s script limit).
# Closed-form leave-one-out slopes now cost O(n) per draw. Record the
# actual Bonferroni resolution even when the 20,000 draw cap binds.
_DIRECTION_AND_OUTLIER_BLOCK = """
optional_stage("steiger", {{
    steiger_fields <- c("pval.exposure", "samplesize.exposure", "pval.outcome", "samplesize.outcome")
    steiger_values <- as.data.frame(lapply(steiger_fields, function(field) {{
        if (field %in% names(dat)) suppressWarnings(as.numeric(dat[[field]])) else rep(NA_real_, nrow(dat))
    }}))
    names(steiger_values) <- steiger_fields
    steiger_absent <- steiger_fields[vapply(steiger_values, function(column) all(is.na(column)), logical(1))]
    steiger_rows <- complete.cases(steiger_values)
    steiger_scale <- "quantitative"
    write_steiger <- function(status, reason, verdict=NA, pval=NA, r2_exposure=NA, r2_outcome=NA) {{
        write.csv(data.frame(status=status, reason=reason, n_variants=sum(steiger_rows),
            scale=steiger_scale,
            correct_causal_direction=verdict, steiger_pval=pval,
            snp_r2.exposure=r2_exposure, snp_r2.outcome=r2_outcome),
            file.path(output_dir, "steiger.csv"), row.names=FALSE)
    }}
    # A binary trait's variance explained is defined on the liability scale, which
    # needs the case and control counts and the population prevalence
    # (TwoSampleMR::add_rsq -> get_r_from_lor when units = "log odds"). Without all
    # three, the p-value / sample-size approximation would treat the trait as
    # quantitative and understate the observed-scale r2 (BMI -> CHD with 6%
    # prevalence passes "correct direction" that way), so the test is declined.
    steiger_binary <- c(exposure = {exposure_binary}, outcome = {outcome_binary})
    steiger_blocked <- character(0)
    for (role in names(steiger_binary)) {{
        if (!isTRUE(steiger_binary[[role]])) next
        needed <- paste0(c("ncase.", "ncontrol.", "prevalence."), role)
        usable <- needed[vapply(needed, function(name) {{
            name %in% names(dat) && all(is.finite(suppressWarnings(as.numeric(dat[[name]]))))
        }}, logical(1))]
        if (length(usable) == length(needed)) {{
            dat[[paste0("units.", role)]] <- "log odds"
            steiger_scale <- "liability"
        }} else {{
            steiger_blocked <- c(steiger_blocked, sprintf(
                "the %s is binary and its liability-scale r2 needs %s (missing: %s)",
                role, paste(needed, collapse = ", "), paste(setdiff(needed, usable), collapse = ", ")))
        }}
    }}
    # Every input the test lacks is named, the sample sizes included: the p-value
    # approximation and the Steiger z test both need samplesize.exposure and
    # samplesize.outcome whatever the scale.
    if (length(steiger_absent) > 0L) {{
        steiger_blocked <- c(steiger_blocked, sprintf("no instrument has %s", paste(steiger_absent, collapse=", ")))
    }}
    if (length(steiger_blocked) > 0L) {{
        steiger_reason <- paste(steiger_blocked, collapse = "; ")
        write_steiger("not_computable", steiger_reason)
        note_skip("steiger", paste("not computable:", steiger_reason))
    }} else {{
        steiger <- directionality_test(dat[steiger_rows, ])
        write_steiger("computed",
            if (all(steiger_rows)) "" else sprintf(
                "%d of %d instruments lack a p-value or sample size and are left out",
                sum(!steiger_rows), nrow(dat)),
            steiger$correct_causal_direction, steiger$steiger_pval,
            steiger$snp_r2.exposure, steiger$snp_r2.outcome)
        cat(sprintf("Steiger (%s scale): correct_causal_direction=%s, p=%.4e\\n",
            steiger_scale, steiger$correct_causal_direction, steiger$steiger_pval))
    }}
}}, on_failure=function(reason, expired) {{
    if (exists("write_steiger")) {{
        tryCatch(write_steiger("failed", reason), error=function(e) note_skip("steiger", e$message))
    }}
}})

optional_stage("mr_presso", {{
    if (!runs("mr_presso")) {{
        # declined above, with its reason
    }} else {{
        presso_columns <- c("beta.outcome", "beta.exposure", "se.outcome", "se.exposure")
        presso_dat <- as.data.frame(dat)
        presso_dat <- presso_dat[complete.cases(presso_dat[, presso_columns]), ]
        presso_threshold <- 0.05
        presso_draws <- max(1000L, min(20000L, ceiling(nrow(presso_dat) / presso_threshold)))
        presso <- presso_single(presso_dat, presso_draws, presso_threshold)
        presso_tests <- presso$`MR-PRESSO results`
        presso_main <- presso$`Main MR results`
        presso_raw <- presso_main[presso_main$`MR Analysis` == "Raw", ]
        presso_fixed <- presso_main[presso_main$`MR Analysis` == "Outlier-corrected", ]
        presso_flagged <- presso_tests$`Distortion Test`$`Outliers Indices`
        outlier_snps <- if (is.numeric(presso_flagged)) presso_dat$SNP[presso_flagged] else character(0)
        # An estimate is reported only when MR-PRESSO flagged variants and gave one for what remains.
        corrected <- length(outlier_snps) > 0L && nrow(presso_fixed) == 1L &&
            isTRUE(is.finite(presso_fixed$`Causal Estimate`))
        presso_reason <- if (is.null(presso_tests$`Outlier Test`)) {{
            sprintf("the global test (p = %s) is not below %s, and MR-PRESSO tests single variants only after a significant global test",
                presso_tests$`Global Test`$Pvalue, presso_threshold)
        }} else if (identical(presso_flagged, "No significant outliers")) {{
            sprintf("no variant reached the Bonferroni-corrected outlier threshold of %s", presso_threshold)
        }} else if (identical(presso_flagged, "All SNPs considered as outliers")) {{
            "the outlier test flagged every variant, so no estimate remains"
        }} else if (corrected) "" else "MR-PRESSO returned no outlier-corrected estimate"
        # MR-PRESSO's own p values come from lm() on the remaining variants (t,
        # variants - 1 degrees of freedom), so its interval uses the same t.
        presso_corrected_df <- nrow(presso_dat) - length(outlier_snps) - 1L
        presso_corrected_q <- if (corrected && presso_corrected_df >= 1L) qt(0.975, presso_corrected_df) else NA_real_
        presso_corrected_lo <- presso_fixed$`Causal Estimate` - presso_corrected_q * presso_fixed$Sd
        presso_corrected_up <- presso_fixed$`Causal Estimate` + presso_corrected_q * presso_fixed$Sd
        write.csv(data.frame(
            global_p = presso_tests$`Global Test`$Pvalue,
            n_outliers = length(outlier_snps),
            outlier_snps = paste(outlier_snps, collapse = ";"),
            n_distributions = presso_draws,
            outlier_resolution = nrow(presso_dat) / presso_draws,
            raw_beta = presso_raw$`Causal Estimate`, raw_se = presso_raw$Sd,
            raw_p = presso_raw$`P-value`,
            corrected_beta = if (corrected) presso_fixed$`Causal Estimate` else NA,
            corrected_se = if (corrected) presso_fixed$Sd else NA,
            corrected_p = if (corrected) presso_fixed$`P-value` else NA,
            corrected_df = if (corrected) presso_corrected_df else NA,
            corrected_lo_ci = if (corrected) presso_corrected_lo else NA,
            corrected_up_ci = if (corrected) presso_corrected_up else NA,
{presso_or_columns}            distortion_coefficient = if (corrected) unname(presso_tests$`Distortion Test`$`Distortion Coefficient`) else NA,
            distortion_p = if (corrected) presso_tests$`Distortion Test`$Pvalue else NA,
            corrected_reason = presso_reason),
            file.path(output_dir, "mrpresso.csv"), row.names=FALSE)
    }}
}})
"""

# --- Shared plot generation block (PDF + PNG) ---

_PLOT_BLOCK = """
diagnostic_plots <- list()
render_diagnostic <- function(name, make_plots, minimum_snps, dependency="") {{
    old_files <- list.files(output_dir,
        pattern=paste0("^", name, "(-[0-9][0-9][0-9])?\\\\.(pdf|png)$"), full.names=TRUE)
    unlink(old_files)
    if (any(file.exists(old_files))) {{
        diagnostic_plots[[name]] <<- list(status="failed",
            reason_code="plot_cleanup_failed", pages=0L)
        return(invisible(NULL))
    }}
    if (sum(dat$mr_keep %in% TRUE) < minimum_snps) {{
        diagnostic_plots[[name]] <<- list(status="skipped",
            reason_code="insufficient_instruments", pages=0L)
        return(invisible(NULL))
    }}
    if (dependency %in% timed_out_stages) {{
        diagnostic_plots[[name]] <<- list(status="skipped", reason_code="stage_timeout",
            stage=dependency, pages=0L)
        return(invisible(NULL))
    }}
    created <- character(0)
    optional_stage(name, {{
        plots <- make_plots()
        if (!is.list(plots) || length(plots) == 0L ||
            !all(vapply(plots, inherits, logical(1), "ggplot"))) {{
            stop("The diagnostic did not return drawable plots")
        }}
        pdf_path <- file.path(output_dir, paste0(name, ".pdf"))
        created <- c(created, pdf_path)
        pdf(pdf_path, width=8, height=6)
        tryCatch({{
            for (plot in plots) print(plot)
        }}, finally=dev.off())
        for (i in seq_along(plots)) {{
            suffix <- if (i == 1L) "" else sprintf("-%03d", i)
            png_path <- file.path(output_dir, paste0(name, suffix, ".png"))
            created <- c(created, png_path)
            png(png_path, width=8, height=6, units="in", res=300)
            tryCatch(print(plots[[i]]), finally=dev.off())
        }}
        diagnostic_plots[[name]] <<- list(status="ready", reason_code="",
            pages=length(plots))
    }}, on_failure=function(reason, expired) {{
        unlink(created)
        diagnostic_plots[[name]] <<- if (expired) {{
            list(status="skipped", reason_code="stage_timeout", stage=name, pages=0L)
        }} else {{
            list(status="failed", reason_code="plot_render_failed", pages=0L)
        }}
    }})
}}
render_diagnostic("scatter_plot", function() mr_scatter_plot(mr_res, dat), 2L)
res_single <- optional_stage("single_variant", mr_singlesnp(dat))
render_diagnostic("forest_plot", function() mr_forest_plot(res_single), 2L, "single_variant")
render_diagnostic("funnel_plot", function() mr_funnel_plot(res_single), 2L, "single_variant")
res_loo <- if (nrow(dat) >= 3L) optional_stage("leave_one_out", mr_leaveoneout(dat)) else NULL
render_diagnostic("loo_plot", function() mr_leaveoneout_plot(res_loo), 3L, "leave_one_out")
write(toJSON(diagnostic_plots, auto_unbox=TRUE),
    file.path(output_dir, "diagnostic-plots.json"))
"""

# --- Effect scale: odds ratios exist only for a binary outcome ---

_OR_LINES = """mr_table$or <- exp(mr_table$b)
mr_table$ci_lower <- exp(mr_table$lo_ci)
mr_table$ci_upper <- exp(mr_table$up_ci)
"""

_PRESSO_OR_COLUMNS = """            # On the ratio scale, as mr_results.csv states its estimates.
            corrected_or = if (corrected) exp(presso_fixed$`Causal Estimate`) else NA,
            corrected_ci_lower = if (corrected) exp(presso_corrected_lo) else NA,
            corrected_ci_upper = if (corrected) exp(presso_corrected_up) else NA,
"""


def effect_format_args(
    outcome_effect_type: str = "unknown", exposure_effect_type: str = "unknown",
) -> dict[str, str]:
    """Template fields that depend on the scale of the two traits.

    Ratio-scale columns are written only for a binary outcome: a continuous or
    unknown outcome keeps beta/se alone, so no writer downstream can print
    exp(beta) as an odds ratio. The Steiger test needs to know which trait is
    binary, because a binary trait's variance explained is a liability-scale
    quantity.
    """
    binary = outcome_effect_type == "binary"
    return {
        "or_lines": _OR_LINES if binary else "",
        "presso_or_columns": _PRESSO_OR_COLUMNS if binary else "",
        "exposure_binary": "TRUE" if exposure_effect_type == "binary" else "FALSE",
        "outcome_binary": "TRUE" if binary else "FALSE",
    }


# --- Instrument extraction from OpenGWAS, shared by the standard and the local-outcome template ---

# extract_instruments() has no population argument and clumps against the
# European panel, so an East-Asian exposure GWAS (BBJ) kept variants that are
# correlated in East Asians as "independent" and the report still said LD
# clumping was completed. The variants are therefore extracted unclumped and
# clumped with clump_data(pop = ...), against the 1000 Genomes super-population
# of the exposure GWAS (EUR, EAS, SAS, AFR, AMR; mr_agent.tools.ld_reference).
# An ancestry that maps to none of them is clumped on the EUR panel and says so.
# Fewer than three instruments at every threshold no longer ends the job: the
# strictest non-empty selection is kept, and the methods it can support run
# (a Wald ratio for one instrument, the inverse-variance weighted estimate for two).
_OPENGWAS_INSTRUMENTS_BLOCK = """
thresholds <- c({thresholds})
exposure_dat <- NULL
strictest_selection <- NULL
strictest_threshold <- NA_real_

for (thresh in thresholds) {{
    tryCatch({{
        candidate <- extract_instruments(outcomes = "{exposure_id}", p1 = thresh, clump = FALSE)
        if (!is.null(candidate) && nrow(candidate) > 0) {{
            candidate <- clump_data(candidate, clump_r2 = 0.001, clump_kb = 10000, pop = "{ld_panel}")
        }}
        exposure_dat <- candidate
        if (!is.null(candidate) && nrow(candidate) > 0 && is.null(strictest_selection)) {{
            strictest_selection <- candidate
            strictest_threshold <- thresh
        }}
        if (!is.null(candidate) && nrow(candidate) >= 3) {{
            cat(sprintf("Found %d IVs at p < %e\\n", nrow(candidate), thresh))
            break
        }}
    }}, error = function(e) {{
        cat(sprintf("Threshold %e failed: %s\\n", thresh, e$message))
        # A refused or unreachable source stops here: the next threshold is
        # another request to the same source and cannot answer differently.
        guard_source_failure("instrument extraction failed", e$message)
        last_extraction_error <<- as.character(e$message)
    }})
}}

if ((is.null(exposure_dat) || nrow(exposure_dat) < 3) && !is.null(strictest_selection)) {{
    exposure_dat <- strictest_selection
    thresh <- strictest_threshold
}}
if (!is.null(exposure_dat)) write.csv(exposure_dat, file.path(output_dir, "selected-source-rows.csv"), row.names=FALSE)
if (is.null(exposure_dat) || nrow(exposure_dat) < 1) {{
    if (nzchar(last_extraction_error)) {{
        mr_fail("analysis_failed", sprintf(
            "instrument extraction failed at every threshold: %s", last_extraction_error))
    }}
    mr_fail("no_instruments", "No instrumental variable reached the selection threshold")
}}
# The threshold that actually selected the instruments, and whether it was relaxed.
used_pval_threshold <- thresh
used_pval_relaxed <- (thresh > thresholds[1])
instrument_selection <- list(mode="opengwas", r2=0.001, kb=10000, ld_rechecked=TRUE,
    reference="{ld_panel}", reference_status="{ld_status}", exposure_population="{ld_label}")
write(toJSON(instrument_selection, auto_unbox=TRUE), file.path(output_dir, "instrument-selection.json"))
"""

# --- Shared downstream analysis block (reused by every template) ---

_MR_DOWNSTREAM_BLOCK = """
dat <- harmonise_data(exposure_dat, outcome_dat)
# How many instruments reached the analysis and why the others did not: the
# counts a STROBE-MR report states, recorded before the rows are dropped.
harmonisation <- list(
    exposure_instruments = length(unique(exposure_dat$SNP)),
    unavailable_in_outcome = length(setdiff(unique(exposure_dat$SNP), unique(outcome_dat$SNP))),
    harmonised_pairs = nrow(dat),
    palindromic = sum(dat$palindromic %in% TRUE),
    dropped_palindromic_ambiguous = sum(dat$ambiguous %in% TRUE & !(dat$mr_keep %in% TRUE)),
    dropped_other = sum(!(dat$mr_keep %in% TRUE) & !(dat$ambiguous %in% TRUE)),
    retained = sum(dat$mr_keep %in% TRUE))
write(toJSON(harmonisation, auto_unbox=TRUE), file.path(output_dir, "harmonisation.json"))
dat <- dat[dat$mr_keep %in% TRUE, ]
write.csv(dat, file.path(output_dir, "harmonised-rows.csv"), row.names=FALSE)
k <- nrow(dat)
if (k < 1) {{
    mr_fail("insufficient_harmonised_snps", "No harmonized instrument remains for the analysis")
}}
decline_below_minimum(k)

# F statistics of the instruments that were analysed (after harmonisation), so
# the count and the mean describe the same set.
f_values <- (dat$beta.exposure / dat$se.exposure)^2
f_stats <- data.frame(snp=dat$SNP, f_statistic=f_values,
    beta=dat$beta.exposure, se=dat$se.exposure, pval=dat$pval.exposure)
write.csv(f_stats, file.path(output_dir, "f_statistics.csv"), row.names=FALSE)
cat(sprintf("Mean F-statistic: %.2f\\n", mean(f_values)))
cat(sprintf("Weak instruments (F<10): %d\\n", sum(f_values < 10)))

mr_res <- mr(dat)
mr_table <- mr_res
# Two instruments: the inverse-variance weighted estimate and each instrument's
# own Wald ratio (Wald 1940; first-order standard error se_out / |beta_exp|).
if (k == 2L && nrow(mr_res) > 0) {{
    optional_stage("per_instrument_wald_ratio", {{
        wald <- data.frame(
            id.exposure = dat$id.exposure, id.outcome = dat$id.outcome,
            outcome = dat$outcome, exposure = dat$exposure,
            method = paste0("Wald ratio (", dat$SNP, ")"), nsnp = 1L,
            b = dat$beta.outcome / dat$beta.exposure,
            se = dat$se.outcome / abs(dat$beta.exposure), stringsAsFactors = FALSE)
        wald$pval <- 2 * pnorm(abs(wald$b / wald$se), lower.tail = FALSE)
        mr_table <- rbind(mr_res[, names(wald)], wald)
    }})
}}
mr_table <- add_intervals(mr_table)
{or_lines}write.csv(mr_table, file.path(output_dir, "mr_results.csv"), row.names=FALSE)

# Checkpoint the primary analysis before any expensive sensitivity work.
i2_gx <- if (k >= 3) isq_gx(dat$beta.exposure, dat$se.exposure) else NA_real_
write_summary <- function(status) {{
    summary <- list(
        exposure_id="{exposure_label}", outcome_id="{outcome_label}",
        n_instruments=k,
        mean_f_statistic=mean(f_values),
        i2_gx=if (is.na(i2_gx)) NULL else i2_gx,
        pval_threshold=used_pval_threshold, pval_threshold_relaxed=used_pval_relaxed,
        status=status, skipped_analyses=I(sensitivity_skipped))
    path <- file.path(output_dir, "mr_summary.json")
    tmp <- paste0(path, ".tmp")
    write(toJSON(summary, auto_unbox=TRUE, null="null"), tmp)
    if (!file.rename(tmp, path)) stop("Cannot publish MR summary")
}}
write_summary("partial")

optional_stage("heterogeneity", {{
    het <- if (k >= 3) mr_heterogeneity(dat) else if (k == 2L) mr_heterogeneity(dat, method_list = c("mr_ivw")) else NULL
    if (!is.null(het)) write.csv(het, file.path(output_dir, "heterogeneity.csv"), row.names=FALSE)
}})

optional_stage("egger_intercept", {{
    if (runs("egger_intercept")) {{
        plt <- mr_pleiotropy_test(dat)
        write.csv(plt, file.path(output_dir, "pleiotropy.csv"), row.names=FALSE)
    }}
}})

""" + _DIRECTION_AND_OUTLIER_BLOCK + _SENSITIVITY_BLOCK + _PLOT_BLOCK + """
write_summary("success")
cat("MR analysis completed successfully\\n")
"""

# Every helper a block calls is defined here, once, before any block runs: a
# block that is cut out of a template (a test, a replay) takes this prelude with
# it and so never calls a function its script does not define.
_PRELUDE = _ERROR_HANDLING_BLOCK + _SKIP_TRACKING_BLOCK + _INSTRUMENT_FLOOR_BLOCK + _INTERVAL_BLOCK + _ISQ_BLOCK + _PRESSO_BLOCK

_HEAD = """
library(TwoSampleMR)
library(ieugwasr)
library(jsonlite)

{token_line}

output_dir <- "{output_dir}"
""" + _PRELUDE

MR_STANDARD_TEMPLATE = _HEAD + _OPENGWAS_INSTRUMENTS_BLOCK + """
outcome_dat <- tryCatch(
    extract_outcome_data(snps=exposure_dat$SNP, outcomes="{outcome_id}"),
    error = function(e) {{
        guard_source_failure("outcome extraction failed", e$message)
        mr_fail("analysis_failed", sprintf("outcome extraction failed: %s", e$message))
    }})
if (is.null(outcome_dat) || nrow(outcome_dat) == 0) {{
    mr_fail("no_outcome_data", "No outcome data available")
}}
""" + _MR_DOWNSTREAM_BLOCK

# --- Removed: MOE, MR-LAP and multivariable MR ---
#
# MOE loaded a random forest that TwoSampleMR does not publish and MR-LAP called
# a function of the MRlap package with arguments it does not have; neither ever
# produced a result.
# The multivariable template was never called by any entry point. Restoring one
# means shipping its reference data and an end-to-end test that runs it.

# --- Local exposure read block ---

_LOCAL_EXPOSURE_READ = """
# --- Read local exposure data ---
used_pval_threshold <- {pval_threshold}
used_pval_relaxed <- FALSE
raw_exp <- read.csv("{exposure_file}", stringsAsFactors=FALSE)
cat(sprintf("Loaded exposure file: %d rows, %d columns\\n", nrow(raw_exp), ncol(raw_exp)))

# Derived columns are added to the raw table BEFORE format_data reads it.
{zscore_block}
{log10p_block}

exposure_dat <- format_data(
    raw_exp,
    type = "exposure",
    snp_col = "{col_snp}",
    beta_col = "{col_beta}",
    se_col = "{col_se}",
    effect_allele_col = "{col_effect_allele}",
    other_allele_col = "{col_other_allele}",
    eaf_col = "{col_eaf}",
    pval_col = "{col_pval}"
    {extra_format_args}
)

# Filter by p-value threshold; a missing p-value never passes.
exposure_dat <- exposure_dat[which(exposure_dat$pval.exposure < {pval_threshold}), ]
write.csv(exposure_dat, file.path(output_dir, "selected-source-rows.csv"), row.names=FALSE)
if (nrow(exposure_dat) < 1) {{
    mr_fail("no_instruments", "No instrumental variable remains after p-value filtering")
}}

# Clump via LD reference or explicitly supplied instrument selection
{clumping_block}

write.csv(exposure_dat, file.path(output_dir, "selected-source-rows.csv"), row.names=FALSE)
if (nrow(exposure_dat) < 1) {{
    mr_fail("no_instruments", "No instrumental variable remains after clumping")
}}
"""

# --- Local outcome read block ---

_LOCAL_OUTCOME_READ = """
# --- Read local outcome data ---
raw_out <- read.csv("{outcome_file}", stringsAsFactors=FALSE)
cat(sprintf("Loaded outcome file: %d rows, %d columns\\n", nrow(raw_out), ncol(raw_out)))

# Derived columns are added to the raw table BEFORE format_data reads it.
{out_zscore_block}
{out_log10p_block}

outcome_dat <- format_data(
    raw_out,
    type = "outcome",
    snp_col = "{out_col_snp}",
    beta_col = "{out_col_beta}",
    se_col = "{out_col_se}",
    effect_allele_col = "{out_col_effect_allele}",
    other_allele_col = "{out_col_other_allele}",
    eaf_col = "{out_col_eaf}",
    pval_col = "{out_col_pval}"
    {out_extra_format_args}
)

# Filter outcome to exposure SNPs
outcome_dat <- outcome_dat[outcome_dat$SNP %in% exposure_dat$SNP, ]
if (nrow(outcome_dat) == 0) {{
    mr_fail("no_outcome_data", "No overlapping SNPs between exposure and outcome")
}}
"""

# --- Z-score derivation block ---

# A Z-score alone carries no scale. Beta and se come from it only with an se
# column (beta = z * se) or with the sample size and the effect-allele frequency
# (Zhu et al. 2016, Nat Genet 48:481, eq. 1: beta = z / sqrt(2p(1-p)(n+z^2)),
# se = 1 / sqrt(2p(1-p)(n+z^2))). With neither, the file cannot be used as an
# exposure or outcome, and the run says that: it used to fall through to
# format_data with no beta column and end as "Insufficient IVs".
ZSCORE_DERIVE_BLOCK = """
# Derive beta (and se) from Z when the file has no beta column.
if ("{z_col}" %in% colnames({data_var}) && !("{col_beta}" %in% colnames({data_var}))) {{
    z_vals <- as.numeric({data_var}[["{z_col}"]])
    if ("{col_se}" %in% colnames({data_var})) {{
        {data_var}[["{col_beta}"]] <- z_vals * as.numeric({data_var}[["{col_se}"]])
        cat("Derived beta from Z-score and se\\n")
    }} else if (nzchar("{n_col}") && "{n_col}" %in% colnames({data_var}) && nzchar("{col_eaf}") && "{col_eaf}" %in% colnames({data_var})) {{
        af <- as.numeric({data_var}[["{col_eaf}"]])
        n_vals <- as.numeric({data_var}[["{n_col}"]])
        denom <- sqrt(2 * af * (1 - af) * (n_vals + z_vals^2))
        {data_var}[["{col_beta}"]] <- z_vals / denom
        {data_var}[["{col_se}"]] <- 1 / denom
        cat("Derived beta and se from Z-score, sample size and allele frequency\\n")
    }} else {{
        mr_fail("mr_input_effect_underivable",
            "The file has a Z-score but no beta, no standard error, and no sample size with an effect-allele frequency; beta cannot be derived")
    }}
}}
"""

# --- LOG10P derivation block ---

LOG10P_DERIVE_BLOCK = """
# Derive p-value from -log10(p)
if ("{log10p_col}" %in% colnames({data_var})) {{
    {data_var}[["{col_pval}"]] <- 10^(-as.numeric({data_var}[["{log10p_col}"]]))
    cat("Derived p-value from LOG10P\\n")
}}
"""


# --- Combined templates ---

MR_LOCAL_EXPOSURE_TEMPLATE = (
    _HEAD
    + _LOCAL_EXPOSURE_READ
    + """
# --- Outcome from OpenGWAS ---
outcome_dat <- tryCatch(
    extract_outcome_data(snps = exposure_dat$SNP, outcomes = "{outcome_id}"),
    error = function(e) {{
        guard_source_failure("outcome extraction failed", e$message)
        mr_fail("analysis_failed", sprintf("outcome extraction failed: %s", e$message))
    }})
if (is.null(outcome_dat) || nrow(outcome_dat) == 0) {{
    mr_fail("no_outcome_data", "No outcome data available from OpenGWAS")
}}
"""
    + _MR_DOWNSTREAM_BLOCK
)

MR_LOCAL_OUTCOME_TEMPLATE = (
    _HEAD
    + _OPENGWAS_INSTRUMENTS_BLOCK
    + _LOCAL_OUTCOME_READ
    + _MR_DOWNSTREAM_BLOCK
)

MR_LOCAL_BOTH_TEMPLATE = (
    _HEAD
    + _LOCAL_EXPOSURE_READ
    + _LOCAL_OUTCOME_READ
    + _MR_DOWNSTREAM_BLOCK
)

# --- Summary forest plot template ---

_FOREST_RATIO = """    all_data$est <- exp(all_data$b)
    all_data$ci_lo <- exp(all_data$lo_ci)
    all_data$ci_hi <- exp(all_data$up_ci)"""

_FOREST_BETA = """    all_data$est <- all_data$b
    all_data$ci_lo <- all_data$lo_ci
    all_data$ci_hi <- all_data$up_ci"""


def forest_format_args(outcome_effect_types) -> dict[str, str]:
    """A ratio axis only when every pooled outcome is binary; otherwise beta."""
    if outcome_effect_types and all(kind == "binary" for kind in outcome_effect_types):
        return {"forest_effect_lines": _FOREST_RATIO, "forest_null": "1", "forest_label": "Odds Ratio (95% CI)"}
    return {"forest_effect_lines": _FOREST_BETA, "forest_null": "0", "forest_label": "Beta (95% CI)"}


MR_FOREST_SUMMARY_TEMPLATE = """
library(ggplot2)
library(jsonlite)

output_dir <- "{output_dir}"
result_files <- c({result_csv_paths})
pair_labels <- c({pair_labels})

all_data <- data.frame()
for (i in seq_along(result_files)) {{
    tryCatch({{
        df <- read.csv(result_files[i])
        # The inverse-variance weighted estimate; a single instrument has only its Wald ratio.
        primary <- df[df$method == "Inverse variance weighted", ]
        if (nrow(primary) == 0) primary <- df[df$method == "Wald ratio", ]
        if (nrow(primary) > 0) {{
            primary$pair <- pair_labels[i]
            all_data <- rbind(all_data, primary[1, ])
        }}
    }}, error = function(e) {{
        cat(sprintf("Skipping %s: %s\\n", result_files[i], e$message))
    }})
}}

if (nrow(all_data) > 0) {{
{forest_effect_lines}
    p <- ggplot(all_data, aes(x=est, y=pair)) +
        geom_point(size=3) +
        geom_errorbarh(aes(xmin=ci_lo, xmax=ci_hi), height=0.2) +
        geom_vline(xintercept={forest_null}, linetype="dashed") +
        labs(x="{forest_label}", y="", title="Summary Forest Plot") +
        theme_minimal()
    ggsave(file.path(output_dir, "summary_forest.pdf"), p, width=10, height=6)
    ggsave(file.path(output_dir, "summary_forest.png"), p,
        width=10, height=6, dpi=300)
    write.csv(all_data, file.path(output_dir, "summary_forest_data.csv"),
        row.names=FALSE)
    cat("Summary forest plot generated\\n")
}} else {{
    cat("No IVW results to plot\\n")
}}
"""
