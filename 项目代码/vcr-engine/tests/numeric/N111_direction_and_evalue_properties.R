# N111 — properties of the direction of a one-sided superiority test (E1-1) and of the E-value at a ratio of exactly 1 (E1-2).
#
# A one-sided test rejects for a BENEFIT, and for a mean or a risk the sign of a benefit is the researcher's. Before 2026-12-11 every one-sided test
# here rejected for a rise only, so a scenario that lowers an event rate (0.30 -> 0.20, 392 per arm, the size design.analytic returns for 90 %
# power) had a simulated power of 0.000 and an analytic "power at the allocated size" of 1e-7 beside a correct sample size. The cases below are
# generators with seeded draws (no property library is in the engine's library), each asserting a property that fails on the old code (the old
# functions have no `direction`, the old E-value at a ratio of 1 reads the limit); the original cases are pinned as examples (N111a, N111f).
# No case needs jsonlite: they call the engine's functions directly.

.n111_gen <- function(n, seed) { set.seed(seed, kind = "Mersenne-Twister"); n }
.n111_flip <- function(direction) if (identical(direction, "lower_better")) "higher_better" else "lower_better"

vcr_case("N111a", "AC-04", function() {
  # the pinned example: a mortality-type outcome, 0.30 -> 0.20, higher_better by default, lower_better by statement
  n <- 392
  lo <- vcr_power_proportions(0.3, 0.2, n, n, 0.025, 1, 0, "lower_better")
  hi <- vcr_power_proportions(0.3, 0.2, n, n, 0.025, 1, 0, "higher_better")
  cont_lo <- vcr_power_means(-5, 12, 121, 121, 0.025, 1, 0, "lower_better")
  cont_hi <- vcr_power_means(-5, 12, 121, 121, 0.025, 1, 0, "higher_better")
  base <- list(design = list(kind = "two_arm_fixed"), endpoint = list(type = "binary"), truth = list(controlRate = 0.3, treatmentRate = 0.2),
               analysis = list(alpha = 0.025, power = 0.9, sided = 1))
  stated <- base; stated$hypothesis <- list(kind = "superiority", direction = "lower_better")
  size <- vcr_job_design_analytic(list(scenario = stated, methodVersion = "1.4.0"))
  at_n <- size$diagnostics$sampleSize$powerAtAllocatedN
  refused <- tryCatch({ vcr_job_design_analytic(list(scenario = base, methodVersion = "1.4.0")); NULL }, vcr_refusal = function(e) e$issue)
  list(pass = lo > 0.85 && hi < 1e-4 && cont_lo > 0.8 && cont_hi < 1e-4 && abs(at_n - 0.9) < 0.01 &&
         identical(size$diagnostics$direction$direction, "lower_better") && identical(size$diagnostics$direction$source, "hypothesis") &&
         !is.null(refused) && identical(refused$code, "scenario_field_missing") && identical(refused$field, "scenario.hypothesis.direction"),
       detail = sprintf("0.30 -> 0.20 at %d/arm: power %.4f lower_better, %.2e higher_better; mean -5 (sd 12, 121/arm) %.4f vs %.2e; design.analytic power at the allocated size %.4f; unstated direction refused as %s",
                        n, lo, hi, cont_lo, cont_hi, at_n, if (is.null(refused)) "NOT REFUSED" else refused$code))
})

vcr_case("N111b", "AC-04", function() {
  # E1-1 mirror: reflecting the effect and the direction together leaves the power (means and proportions) unchanged
  set.seed(1211L); worst <- 0
  for (i in 1:300) {
    n1 <- sample(20:400, 1); n0 <- sample(20:400, 1); sd <- runif(1, 0.5, 20); delta <- runif(1, -2, 2) * sd; alpha <- sample(c(0.025, 0.05), 1)
    dir <- sample(c("higher_better", "lower_better"), 1)
    a <- vcr_power_means(delta, sd, n1, n0, alpha, 1, 0, dir); b <- vcr_power_means(-delta, sd, n1, n0, alpha, 1, 0, .n111_flip(dir))
    worst <- max(worst, abs(a - b))
    m <- sample(30:500, 1); p0 <- runif(1, 0.05, 0.95); p1 <- min(max(p0 + runif(1, -0.3, 0.3), 0.01), 0.99)
    # an equal allocation makes the swap of the two rates a reflection of the whole design
    a <- vcr_power_proportions(p0, p1, m, m, alpha, 1, 0, dir); b <- vcr_power_proportions(p1, p0, m, m, alpha, 1, 0, .n111_flip(dir))
    worst <- max(worst, abs(a - b))
  }
  list(pass = worst < 1e-9, detail = sprintf("600 mirrored pairs, largest power difference %.1e", worst))
})

vcr_case("N111c", "AC-04", function() {
  # E1-1 decision mirror: the same data analysed with the mirrored effect and direction reaches the same decision, and a two-sided test
  # ignores the direction altogether
  set.seed(1212L); bad <- 0L; two <- 0L; made <- 0L
  for (i in 1:200) {
    n1 <- sample(15:120, 1); n0 <- sample(15:120, 1); effect <- runif(1, -1, 1)
    d <- vcr_sim_continuous(n1, n0, effect, 1, 0)
    dir <- sample(c("higher_better", "lower_better"), 1)
    a <- vcr_analyse_ttest(d, 0.025, 1, 0, dir)
    m <- d; m$y <- -m$y
    b <- vcr_analyse_ttest(m, 0.025, 1, 0, .n111_flip(dir))
    if (!isTRUE(all.equal(unname(a[c("statistic", "p", "reject")]), unname(b[c("statistic", "p", "reject")]), tolerance = 1e-10))) bad <- bad + 1L
    p0 <- runif(1, 0.1, 0.9); p1 <- min(max(p0 + runif(1, -0.25, 0.25), 0.02), 0.98)
    db <- vcr_sim_binary(n1, n0, p0, p_treat = p1)
    ra <- vcr_analyse_risk_difference(db, 0.025, 1, 0, dir)
    sw <- db; sw$arm <- 1L - sw$arm      # the arms exchange roles: the effect and the direction mirror
    rb <- vcr_analyse_risk_difference(sw, 0.025, 1, 0, .n111_flip(dir))
    if (!isTRUE(all.equal(unname(ra[c("statistic", "reject")]), unname(rb[c("statistic", "reject")]), tolerance = 1e-10))) bad <- bad + 1L
    la <- vcr_analyse_logistic(db, 0.025, 1, character(), dir); lb <- vcr_analyse_logistic(sw, 0.025, 1, character(), .n111_flip(dir))
    if (!isTRUE(all.equal(unname(la[["reject"]]), unname(lb[["reject"]])))) bad <- bad + 1L
    ca <- vcr_analyse_ancova(d, 0.025, 1, "x", dir); cb <- vcr_analyse_ancova(m, 0.025, 1, "x", .n111_flip(dir))
    if (!identical(unname(ca[["reject"]]), unname(cb[["reject"]]))) bad <- bad + 1L
    # two-sided: direction is not read
    t2 <- vcr_analyse_ttest(d, 0.025, 2, 0, "lower_better"); t1 <- vcr_analyse_ttest(d, 0.025, 2, 0, "higher_better")
    r2 <- vcr_analyse_risk_difference(db, 0.025, 2, 0, "lower_better"); r1 <- vcr_analyse_risk_difference(db, 0.025, 2, 0, "higher_better")
    if (!isTRUE(all.equal(t1, t2)) || !isTRUE(all.equal(r1, r2))) two <- two + 1L
    made <- made + 1L
  }
  list(pass = bad == 0L && two == 0L && made == 200L, detail = sprintf("%d generated datasets: %d mirrored decisions differ, %d two-sided results depend on the direction", made, bad, two))
})

vcr_case("N111d", "AC-04", function() {
  # E1-1 monotonicity: for an effect on the benefit side, power is non-decreasing in the sample size and in the absolute effect, and the
  # two-sided power is not above the one-sided power at the same alpha
  set.seed(1213L); viol <- c(n = 0L, effect = 0L, sided = 0L)
  for (i in 1:250) {
    dir <- sample(c("higher_better", "lower_better"), 1); s <- if (identical(dir, "lower_better")) -1 else 1
    alpha <- sample(c(0.025, 0.05), 1); sd <- runif(1, 0.5, 10); delta <- s * runif(1, 0.05, 1.5) * sd; n <- sample(20:300, 1)
    f <- function(delta, n, sided = 1) vcr_power_means(delta, sd, n, n, alpha, sided, 0, dir)
    if (f(delta, n + 10) < f(delta, n) - 1e-12) viol[["n"]] <- viol[["n"]] + 1L
    if (f(delta * 1.3, n) < f(delta, n) - 1e-12) viol[["effect"]] <- viol[["effect"]] + 1L
    if (f(delta, n, 2) > f(delta, n, 1) + 1e-12) viol[["sided"]] <- viol[["sided"]] + 1L
    p0 <- runif(1, 0.15, 0.85); step <- runif(1, 0.02, 0.12); p1 <- p0 + s * step
    g <- function(p1, n, sided = 1) vcr_power_proportions(p0, p1, n, n, alpha, sided, 0, dir)
    if (g(p1, n + 10) < g(p1, n) - 1e-12) viol[["n"]] <- viol[["n"]] + 1L
    if (g(p0 + s * step * 1.3, n) < g(p1, n) - 1e-12) viol[["effect"]] <- viol[["effect"]] + 1L
    if (g(p1, n, 2) > g(p1, n, 1) + 1e-12) viol[["sided"]] <- viol[["sided"]] + 1L
  }
  list(pass = all(viol == 0L), detail = sprintf("500 generated designs: %d non-monotone in n, %d in the effect, %d two-sided above one-sided", viol[["n"]], viol[["effect"]], viol[["sided"]]))
})

vcr_case("N111e", "AC-04", function() {
  # E1-1 analytic against simulated power, oriented by the direction, within Monte-Carlo error, through the scenario runner the engine uses
  set.seed(1214L); R <- 1500L; off <- character(0)
  cases <- list(
    list(e = "continuous", truth = list(effect = -0.4, sd = 1), dir = "lower_better", n = 60L),
    list(e = "continuous", truth = list(effect = 0.4, sd = 1), dir = "higher_better", n = 60L),
    list(e = "binary", truth = list(controlRate = 0.4, treatmentRate = 0.25), dir = "lower_better", n = 110L),
    list(e = "binary", truth = list(controlRate = 0.25, treatmentRate = 0.4), dir = "higher_better", n = 110L),
    list(e = "binary", truth = list(controlRate = 0.5, riskDifference = -0.15), dir = "lower_better", n = 120L))
  for (k in seq_along(cases)) {
    cs <- cases[[k]]
    sc <- list(design = list(kind = "two_arm_fixed", nTreat = cs$n, nControl = cs$n), endpoint = list(type = cs$e), truth = cs$truth,
               analysis = list(method = if (identical(cs$e, "continuous")) "ttest" else "risk_difference", alpha = 0.025, sided = 1),
               hypothesis = list(kind = "superiority", direction = cs$dir))
    runner <- vcr_scenario_runner(sc)
    rej <- vapply(seq_len(R), function(i) unname(runner$run(i)[["reject"]]), numeric(1))
    sim <- mean(rej); se <- sqrt(max(sim * (1 - sim), 0.01) / R)
    exact <- if (identical(cs$e, "continuous")) vcr_power_means(cs$truth$effect, 1, cs$n, cs$n, 0.025, 1, 0, cs$dir)
             else vcr_power_proportions(cs$truth$controlRate, cs$truth$controlRate + (cs$truth$riskDifference %||% (cs$truth$treatmentRate - cs$truth$controlRate)), cs$n, cs$n, 0.025, 1, 0, cs$dir)
    # the pooled-score and Wald forms differ from the normal approximation by a little; 4 MCSE plus 0.03 is the room the existing N-cases allow
    if (abs(sim - exact) > 4 * se + 0.03) off <- c(off, sprintf("case %d: simulated %.3f vs analytic %.3f", k, sim, exact))
  }
  list(pass = !length(off), detail = if (length(off)) paste(off, collapse = "; ") else sprintf("5 generated scenarios, %d replicates each, analytic power within 4 MCSE + 0.03 of the simulation", R))
})

vcr_case("N111f", "AC-04", function() {
  # E1-1: a direction that is only the default, a negative expected effect and a one-sided test are declined with the reason; a stated
  # direction, a two-sided test, a positive effect and a non-inferiority hypothesis are not; sizing against a STATED wrong side is declined too
  code_of <- function(f) tryCatch({ f(); "none" }, vcr_refusal = function(e) e$issue$code)
  set.seed(1215L); wrong <- 0L; total <- 0L
  for (i in 1:120) {
    e <- sample(c("continuous", "binary"), 1); sided <- sample(c(1, 2), 1)
    neg <- sample(c(TRUE, FALSE), 1)
    truth <- if (identical(e, "continuous")) list(effect = (if (neg) -1 else 1) * runif(1, 0.1, 1), sd = 1)
             else { p0 <- runif(1, 0.3, 0.7); list(controlRate = p0, treatmentRate = p0 + (if (neg) -1 else 1) * runif(1, 0.02, 0.2)) }
    sc <- list(design = list(kind = "two_arm_fixed", nTreat = 50, nControl = 50), endpoint = list(type = e), truth = truth, analysis = list(sided = sided))
    want_refusal <- neg && sided == 1
    got <- code_of(function() vcr_direction(sc, sided, refuse = TRUE))
    if (!identical(got, if (want_refusal) "scenario_field_missing" else "none")) wrong <- wrong + 1L
    sc$hypothesis <- list(kind = "superiority", direction = "lower_better")
    if (!identical(code_of(function() vcr_direction(sc, sided, refuse = TRUE)), "none")) wrong <- wrong + 1L
    total <- total + 2L
  }
  # a stated direction with the effect on the wrong side has a finite size and a power that falls as patients are added: sizing is declined
  against <- list(design = list(kind = "two_arm_fixed"), endpoint = list(type = "continuous"), truth = list(effect = 5, sd = 12),
                  analysis = list(alpha = 0.025, power = 0.9, sided = 1), hypothesis = list(kind = "superiority", direction = "lower_better"))
  sizing <- code_of(function() vcr_job_design_analytic(list(scenario = against, methodVersion = "1.4.0")))
  ni <- list(design = list(kind = "two_arm_fixed"), endpoint = list(type = "continuous"), truth = list(effect = 0.5, sd = 1),
             analysis = list(alpha = 0.025, power = 0.9, sided = 1), hypothesis = list(kind = "non_inferiority", margin = 0.3, direction = "higher_better"))
  ni_ok <- identical(code_of(function() vcr_job_design_analytic(list(scenario = ni, methodVersion = "1.4.0"))), "none")
  list(pass = wrong == 0L && identical(sizing, "effect_against_direction") && ni_ok,
       detail = sprintf("%d generated decisions, %d wrong; sizing a stated wrong-side effect: %s; non-inferiority sizing untouched: %s", total, wrong, sizing, ni_ok))
})

vcr_case("N111g", "AC-30", function() {
  # E1-2: the E-value is >= 1, is exactly 1 when the interval includes the null (an estimate of exactly 1 always does), and does not
  # decrease as the estimate moves away from the null (VanderWeele & Ding 2017, equation 2 and the confidence-limit rule)
  set.seed(1216L); bad <- character(0)
  one <- vcr_evalue_after(1, low = 0.8, high = 1.25)     # the pinned example of the finding: estimate 1, limit 0.8 had given 1.81
  job <- vcr_job_evalue(list(scenario = list(riskRatio = 1, confidenceLimit = 0.8)))
  got <- c(one$measures[[1]]$value, one$measures[[2]]$value, job$measures[[1]]$value, job$measures[[2]]$value)
  if (!all(got == 1)) bad <- c(bad, sprintf("rr 1: %s", paste(format(got), collapse = " ")))
  for (i in 1:400) {
    scale <- sample(c("risk_ratio", "odds_ratio", "hazard_ratio"), 1); rare <- sample(c(TRUE, FALSE), 1)
    rr <- exp(runif(1, -1.5, 1.5)); if (runif(1) < 0.1) rr <- 1
    far <- exp(runif(1, 0, 1))                 # width of the interval, as a ratio
    cl <- if (rr >= 1) rr / far else rr * far                                          # the limit nearer the null
    if (rr == 1) cl <- exp(runif(1, -1, 1))
    r <- vcr_job_evalue(list(scenario = list(riskRatio = rr, confidenceLimit = cl, scale = scale, rare = rare)))
    point <- r$measures[[1]]$value; lim <- r$measures[[2]]$value
    includes_null <- rr == 1 || (rr > 1 && cl <= 1) || (rr < 1 && cl >= 1)
    if (!(point >= 1 && lim >= 1 && lim <= point + 1e-12)) bad <- c(bad, sprintf("ordering: rr %.4f cl %.4f point %.4f limit %.4f", rr, cl, point, lim))
    if (includes_null && lim != 1) bad <- c(bad, sprintf("interval includes the null but the limit's E-value is %.4f (rr %.4f, cl %.4f)", lim, rr, cl))
    if (!includes_null && !(lim > 1)) bad <- c(bad, sprintf("interval excludes the null but the limit's E-value is %.4f", lim))
    # monotone: a larger distance from the null (same side) never gives a smaller point E-value
    away <- if (rr >= 1) rr * 1.2 else rr / 1.2
    r2 <- vcr_job_evalue(list(scenario = list(riskRatio = away, scale = scale, rare = rare)))
    if (r2$measures[[1]]$value < point - 1e-12) bad <- c(bad, sprintf("not monotone at %.4f -> %.4f", rr, away))
  }
  list(pass = !length(bad), detail = if (length(bad)) paste(utils::head(bad, 3), collapse = " | ") else "ratio 1 and limit 0.8 gives 1 and 1; 400 generated estimates: E-values >= 1, limit <= point, 1 whenever the interval includes the null, monotone in the distance")
})
