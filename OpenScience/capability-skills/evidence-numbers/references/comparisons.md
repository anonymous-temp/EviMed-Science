# Checking comparative prose

## Direction of effect

Check every comparison in the report and reply against its cited values, including group order, units, endpoint and time points. Verify that words such as “higher” or “fell” agree with the numerical order. For a risk, odds or hazard ratio, name the numerator and reference group and say whether the event is desirable. A ratio below one favors the numerator group for an undesirable event and favors the reference group for a desirable event. Above one the directions reverse. Report uncertainty and distinguish a favorable observed direction from evidence of a causal benefit. A difference between point estimates alone cannot establish a change over time or a difference between groups.

## Attribution

Trace a figure to the source definition of the numerator, denominator and observation window. Keep a combined count or rate attached to the full set of events or reasons in both the rationale and summary. Attribute a figure to one component only with a supported breakdown on the same basis. If categories overlap, subtraction alone cannot isolate a component. State when its contribution is unknown.

## Causal contrast

Compare the question with the groups actually studied. Separate associations against different reference groups do not identify the effect of choosing one strategy over the other. Report each comparison with its own reference and uncertainty. Before claiming benefit, explain how the design and assumptions support the target causal contrast, including how selection and confounding were addressed. Otherwise keep the causal question open.

## Analysis population

Name the analysis population and censoring or denominator rule exactly as the source table and methods define them, in both structured applicability fields and prose. Never narrow a whole-cohort estimate (including one where non-entrants or non-survivors are censored or contribute last observations) to a subgroup, nor widen a subgroup estimate to the whole cohort.

## Off-treatment and post-trial exposure

When describing an off-treatment, withdrawal or post-trial period—including in summaries and practice points—state exactly what stopped (for example, allocated study drug rather than all therapy in the class), distinguish median follow-up from a fixed regimen, and report any open-label, crossover or background exposure the source gives.

## Noninferiority and equivalence

Judge noninferiority or equivalence by comparing the prespecified confidence interval to the prespecified margin, not by a point estimate or significance label alone. When the interval crosses the noninferiority margin and still includes no difference (equal performance), the result is inconclusive—never proof of inferiority, harm or non-transferability. When noninferiority is not established, state that directly and report the plausible range of differences; reserve a conclusion of inferiority or non-transferability for when the interval lies wholly on the worse side of no difference (or meets a prespecified inferiority criterion).

Compute the verdict with `python3 scripts/derived_calc.py ni-verdict` and a subgroup difference with `interaction`; copy the case, verdict and assumptions from the result rather than classifying the interval by reading it.
