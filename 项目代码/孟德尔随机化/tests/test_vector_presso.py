"""Single-exposure MR-PRESSO numerical, performance and interruption controls."""
import json
import subprocess

import pytest

import r_stub
from mr_agent.analysis.delivery import diagnostic_plot_checks
from mr_agent.tools import mr_executor as executor
from r_scripts import templates

pytestmark = r_stub.requires_r


def run_r(tmp_path, script, timeout=90):
    path = tmp_path / "probe.R"
    path.write_text(templates._PRELUDE.format() + script)
    process = subprocess.run(
        ["Rscript", "--vanilla", str(path)], cwd=tmp_path, env=executor._r_subprocess_env(),
        capture_output=True, text=True, timeout=timeout,
    )
    assert process.returncode == 0, process.stderr + process.stdout
    return process.stdout


# Literal row deletion, one simulation at a time. The package fits observed
# models for prediction on every draw. They are identical, so reuse them here.
ORACLE = r'''
reference <- function(d, draws) {
    x <- abs(d$beta.exposure)
    y <- d$beta.outcome * sign(d$beta.exposure)
    w <- 1 / d$se.outcome^2
    n <- length(x)
    slopes <- function(a, b) {
        fit <- numeric(n)
        for (i in seq_len(n)) {
            X <- (a * sqrt(w))[-i]
            Y <- (b * sqrt(w))[-i]
            fit[i] <- crossprod(X, Y) / crossprod(X)
        }
        fit
    }
    b <- slopes(x, y)
    pred <- sapply(seq_len(n), function(i)
        predict(lm(y ~ x - 1, weights=w, subset=-i), newdata=data.frame(x=x[i])))
    obs <- (y - b * x)^2
    rss <- sum(w * obs)
    global <- 0
    counts <- numeric(n)
    for (j in seq_len(draws)) {
        a <- rnorm(n, x, d$se.exposure)
        z <- rnorm(n, pred, d$se.outcome)
        global <- global + (sum(w * (z - slopes(a, z) * a)^2) > rss)
        counts <- counts + ((z - b * a)^2 > obs)
    }
    list(b=b, obs=obs, rss=rss, global=global/draws, adj=pmin(1, counts/draws*n))
}
# Zero hits are printed as upper bounds. Compare the underlying counts.
empirical <- function(p) as.numeric(ifelse(startsWith(as.character(p), "<"), 0, p))
agree <- function(actual, expected, draws, multiplier=1) {
    # Six binomial standard errors of a difference of two independent MC
    # proportions, propagated through Bonferroni. Shared normals also permit
    # the stricter exact-count comparison below.
    prob <- expected / multiplier
    tol <- 6 * multiplier * sqrt(2 * prob * (1 - prob) / draws)
    stopifnot(all(abs(empirical(actual) - expected) <= tol + 1e-12))
}
dataset <- function(n, planted) {
    set.seed(900 + n)
    x <- runif(n, .07, .16) * sample(c(-1,1), n, replace=TRUE)
    x[1] <- -.035
    sy <- runif(n, .008, .012)
    y <- .35 * x + rnorm(n, 0, sy * .6)
    if (planted) y[1] <- y[1] + .12
    data.frame(beta.exposure=x, beta.outcome=y, se.exposure=runif(n, .002, .009), se.outcome=sy)
}
'''


def test_presso_generated_reference_and_package(tmp_path):
    output = run_r(tmp_path, ORACLE + r'''
cases <- 0L
for (n in c(4, 8, 30, 78, 120)) for (planted in c(FALSE, TRUE)) {
    d <- dataset(n, planted)
    draws <- max(1000L, n * 20L)
    set.seed(45)
    ref <- reference(d, draws)
    set.seed(45)
    result <- presso_single(d, draws)
    tests <- result[[2]]
    main <- result[[1]]
    obs <- with(d, presso_loo(beta.exposure, beta.outcome, 1/se.outcome^2))
    stopifnot(max(abs(ref$b - obs)) < 1e-9, abs(tests[[1]]$RSSobs - ref$rss) < 1e-9,
              max(abs(ref$obs - (d$beta.outcome - obs * d$beta.exposure)^2)) < 1e-9)
    agree(tests[[1]]$Pvalue, ref$global, draws)
    stopifnot(empirical(tests[[1]]$Pvalue) == ref$global)
    if (planted) {
        stopifnot(max(abs(tests[[2]]$RSSobs - ref$obs)) < 1e-9,
                  max(abs(empirical(tests[[2]]$Pvalue) - ref$adj)) < 1e-12,
                  identical(tests[[3]][[1]], which(ref$adj <= .05)),
                  1L %in% tests[[3]][[1]])
        agree(tests[[2]]$Pvalue, ref$adj, draws, n)
        if (n >= 8) stopifnot(abs(main[2,3] - .35) < abs(main[1,3] - .35))
    } else {
        stopifnot(length(tests) == 1L, all(is.na(main[2,3:6])))
    }
    # One small real comparison bounds the cost of upstream's quadratic loop.
    if (n == 8 && planted && requireNamespace("MRPRESSO", quietly=TRUE)) {
        original <- MRPRESSO::mr_presso("beta.outcome","beta.exposure","se.outcome","se.exposure",
            d, OUTLIERtest=TRUE, DISTORTIONtest=TRUE, NbDistribution=draws, seed=45)
        other <- original[[2]]
        stopifnot(isTRUE(all.equal(main, original[[1]], tolerance=1e-9)),
                  abs(tests[[1]]$RSSobs - other[[1]]$RSSobs) < 1e-9,
                  max(abs(tests[[2]]$RSSobs - other[[2]]$RSSobs)) < 1e-9,
                  identical(tests[[3]][[1]], other[[3]][[1]]),
                  abs(tests[[3]][[2]] - other[[3]][[2]]) < 1e-9)
        agree(tests[[1]]$Pvalue, empirical(other[[1]]$Pvalue), draws)
        agree(tests[[2]]$Pvalue, empirical(other[[2]]$Pvalue), draws, n)
        agree(tests[[3]]$Pvalue, empirical(other[[3]]$Pvalue), draws)
        cat("real package", as.character(packageVersion("MRPRESSO")), "\n")
    }
    cases <- cases + 1L
}
cat("cases", cases, "\n")
''')
    print(output)
    assert "cases 10" in output


def test_presso_timing_and_repeatability(tmp_path):
    output = run_r(tmp_path, ORACLE + r'''
for (n in c(78, 150)) {
    d <- dataset(n, TRUE)
    d$beta.outcome[1] <- .25  # Force the distortion path even with 150 variants.
    set.seed(45)
    elapsed <- system.time(a <- presso_single(d, n * 20L))[["elapsed"]]
    cat(n, elapsed, "\n")
    set.seed(45)
    stopifnot(elapsed < 20, 1L %in% a[[2]][[3]][[1]], identical(a, presso_single(d, n * 20L)))
}
''', timeout=50)
    print(output)
    assert [int(line.split()[0]) for line in output.splitlines()] == [78, 150]


SYNTHETIC = r'''
instruments <- data.frame(SNP=paste0("rs", 1:8), beta=seq(.08,.15,.01),
    se=.005, pval=1e-11, effect_allele="A", other_allele="C", eaf=.25, samplesize=10000)
extract_instruments <- function(...) format_data(instruments, "exposure", samplesize_col="samplesize")
clump_data <- function(dat, ...) dat
extract_outcome_data <- function(...) {
    instruments$beta <- instruments$beta * .3 + rep(c(-.002, .002), 4)
    format_data(instruments, "outcome", samplesize_col="samplesize")
}
'''


@pytest.mark.parametrize("slow", ["steiger", "mr_presso", "all"])
def test_executor_stage_timeout_keeps_primary_and_reaches_summary(tmp_path, slow):
    assert 0 < sum(executor._STAGE_TIMEOUT_SEC.values()) < executor._R_TIMEOUT_SEC
    script = executor._build_standard_script("e", "o", tmp_path, "", [5e-8])
    # Exercise the real stage boundaries with a sleeping stand-in replacing
    # only the slow expressions. All other stages retain their real bodies.
    names = 'names(stage_seconds)' if slow == "all" else json.dumps(slow)
    script = script.replace("timed_out_stages <- character(0)",
                            f"timed_out_stages <- character(0)\nslow <- {names}\nstage_seconds[slow] <- .05")
    script = script.replace("force(expr)", "if (name %in% slow) Sys.sleep(.2) else force(expr)")
    process = r_stub.run_template(script, tmp_path, setup=SYNTHETIC, timeout=15)
    assert process.returncode == 0, process.stderr
    assert json.loads((tmp_path / "mr_summary.json").read_text())["status"] == "success"
    result = executor._parse_results("e", "o", tmp_path)
    assert result.mr_results and result.n_instruments == 8
    expected = {slow} if slow != "all" else set(executor._STAGE_TIMEOUT_SEC) - {
        "per_instrument_wald_ratio", "forest_plot", "funnel_plot", "loo_plot",
    }
    for stage in expected:
        assert f"{stage}: not finished within 0.05 s" in result.skipped_analyses
    if slow == "all":
        checks = diagnostic_plot_checks(result)
        assert all(item == {"status": "skipped", "reason": "stage_timeout"} for item in checks.values())
        stale = tmp_path / "loo_plot.png"
        stale.write_bytes(b"stale")
        assert diagnostic_plot_checks(result)["loo_plot"]["status"] == "failed"
        stale.unlink()
        result.skipped_analyses.clear()
        assert all(item["status"] == "failed" for item in diagnostic_plot_checks(result).values())
    else:
        assert result.heterogeneity
        assert (result.presso_global_pval is not None) == (slow != "mr_presso")
        assert (result.steiger_status == "computed") == (slow != "steiger")
        assert any(skip.startswith("radial_mr:") for skip in result.skipped_analyses)


@pytest.mark.parametrize("summary,table", [(True, True), (False, True), (True, False), (False, False)])
def test_executor_outer_timeout_preserves_only_fresh_results(tmp_path, monkeypatch, summary, table):
    (tmp_path / "mr_results.csv").write_text("method,nsnp,b,se,pval\nIVW,4,99,.2,.5\n")
    (tmp_path / "mr_summary.json").write_text('{"n_instruments":4}')
    (tmp_path / "mr_error.json").write_text('{"code":"analysis_failed"}')
    script = ""
    if table:
        script += 'writeLines(c("method,nsnp,b,se,pval","IVW,8,.3,.04,.001"),"mr_results.csv")\n'
    if summary:
        script += """writeLines('{"n_instruments":8,"mean_f_statistic":21}',"mr_summary.json")\n"""
    monkeypatch.setattr(executor, "_build_standard_script", lambda *args: script + "Sys.sleep(10)")
    monkeypatch.setattr(executor, "_R_TIMEOUT_SEC", 1)
    result = executor.run_mr_analysis("e", "o", tmp_path)
    assert result.analysis_status == ("partial" if table or summary else "failed")
    assert result.analysis_error_code == "mr_r_timeout"
    assert result.n_instruments == (8 if table or summary else 0)
    assert [item.beta for item in result.mr_results] == ([.3] if table else [])
    assert (result.f_statistic_mean == 21) == summary


def test_presso_distortion_retains_upstream_prefix_and_truncation(tmp_path):
    run_r(tmp_path, ORACLE + r'''
d <- dataset(8, TRUE)
x <- d$beta.exposure
y <- d$beta.outcome
w <- 1/d$se.outcome^2
slope <- function(i) unname(coef(lm(y ~ -1 + x, weights=w, subset=i)))
raw <- slope(1:8)
draws <- 1000L
set.seed(72)
for (flagged in list(1L, c(1L,3L), 1:4, 1:5)) {
    pool <- setdiff(1:8, flagged)
    corrected <- slope(pool)
    obs <- (raw - corrected) / abs(corrected)
    simulated <- replicate(draws, {
        indices <- c(flagged, replicate(length(pool), sample(pool)[1]))
        b <- slope(indices[seq_along(pool)])
        (raw - b) / abs(b)
    })
    got <- presso_distortion(x, y, w, flagged, raw, corrected, draws, 32L)
    stopifnot(abs(got[[2]] - 100 * obs) < 1e-9)
    agree(got$Pvalue, mean(abs(simulated) > abs(obs)), draws)
}
''')


def test_executor_interruptible_stage_restores_time_limit(tmp_path):
    run_r(tmp_path, r'''
stage_seconds["mr_presso"] <- .1
optional_stage("mr_presso", { while (TRUE) { sqrt(2) } })
stopifnot(identical(sensitivity_skipped, "mr_presso: not finished within 0.1 s"))
optional_stage("steiger", { Sys.sleep(.2); completed <- TRUE })
stopifnot(completed, length(sensitivity_skipped) == 1L)
''', timeout=5)


def test_presso_package_includes_exact_bonferroni_boundary(tmp_path):
    run_r(tmp_path, r'''
x <- seq(.05, .15, length.out=50)
d <- data.frame(beta.exposure=x, beta.outcome=.3*x+c(.15, .033, rep(0,48)),
                se.exposure=.002, se.outcome=.01)
set.seed(2)
tests <- presso_single(d, 1000L)[[2]]
stopifnot(tests[[2]]$Pvalue[2] == "0.05", identical(tests[[3]][[1]], 1:2))
''')
