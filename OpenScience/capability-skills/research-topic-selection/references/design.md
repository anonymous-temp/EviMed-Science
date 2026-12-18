# Checking a proposed study

## Decision contrast

State the target population, outcome and time window. For a descriptive question, specify the quantity and its denominator where applicable. For a comparison, name the groups or strategies and effect scale. Show how the estimator yields the requested quantity. A conditional odds ratio or hazard ratio alone cannot give a marginal risk difference or risk ratio. When absolute risks are identifiable, one option is marginal standardization. Predict risk by the target time under each strategy, average each set of predictions over the same target population, then subtract or divide those averages in the specified order. If the sampling design leaves baseline risks or target weights unidentified, name the additional data or change the design. Flag any change to the question.

## Interaction

Report the interaction estimate and interval on the chosen scale, with stratum sizes and event counts where available. An interval containing the null (zero for a difference, one for a ratio) may still allow important effect modification, especially with sparse strata. State which differences remain plausible. Equivalence requires a justified, prespecified margin and an appropriate interval wholly within the equivalence bounds. Neither a null result nor equivalence establishes a mechanism.

## Feasibility

Check feasibility independently per question, estimand and fallback, and keep the same rule across study plans, risk tables and next steps. For each estimand, list the required fields, event granularity, linkage keys, measurement times and history (including continuity of observation), and match them to confirmed data; distinguish confirmed shortfalls from unchecked coverage. If a required input is absent, do not keep the estimand under a coarser substitute: drop it, mark it conditional on obtaining that input, or state the redesigned question. A missing field or failed linkage removes only the questions or components that need it; keep every question, outcome, denominator and window that remains computable from available records.

The keep, drop or conditional decision is a set operation, so run it instead of judging it by eye: write each question's (and each component's) required fields, the audit's confirmed fields and its confirmed-absent fields to a JSON file, then run `python3 "scripts/feasibility_matrix.py" --input feasibility-input.json --output feasibility-matrix.json --markdown` (layout in the script's docstring). A field in neither list is unchecked, which the output keeps apart from absent. A question that states no required field comes back `unassessed`, never kept. Listing the fields is your judgment and belongs in the report; the decision, the missing fields behind it and the components that survive are the script's, and the study plans, risk table and next steps all quote that one table.

## Staffing

Match essential tasks to available people, skills and time before recommending a design. Separate optional quality checks from those needed for the claim. Repeated ratings by one person can assess within-rater repeatability but cannot establish between-rater agreement, even with enough total hours. If a required role is missing, make that design conditional and identify what the available team can answer now.
