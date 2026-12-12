---
name: evidence-numbers
description: Compute the figures an evidence report derives from sources (number needed to treat or harm, cumulative risk from a rate or hazard ratio, ICER with its direction) and list the report numbers no source row carries.
---

# Evidence numbers

A report's statistics come from tools, never from mental arithmetic. Two scripts
in `scripts/` cover the figures an evidence package derives; both print JSON and
decline, with the reason in the result, an input they cannot compute from.

## Derived figures

`python3 scripts/derived_calc.py <operation> ...` — each result carries the value,
the formula with its reference and the assumptions it rests on; copy the value and
the assumptions into the claim or the table cell, and state the time horizon.

- `nnt --control-risk P --treatment-risk P [--arr-ci-low X --arr-ci-high X]` —
  absolute risk reduction and the number needed to treat (or harm, when the
  treatment raises risk), rounded up to a whole patient; a risk-difference
  interval that crosses zero gives the two-sided NNT interval of Altman (BMJ 1998).
- `rate-to-risk --rate R [--per-person-years N] --years T [--rate-ci-low X --rate-ci-high X]` —
  the cumulative risk over T years from an event rate, assuming a constant rate.
- `risk-under-hr --control-risk P --hr H [--hr-ci-low X --hr-ci-high X]` — the
  treated group's risk under a hazard ratio, assuming proportional hazards over
  one horizon.
- `icer --cost-treatment C --cost-control C --effect-treatment E --effect-control E` —
  the incremental cost-effectiveness ratio with its quadrant, so the direction
  of the comparison is stated in words (dominant, dominated, more costly and more
  effective, less costly and less effective).

A pooled estimate across studies is `mcp__evimed__research_calculate` (`meta.dl`).
A figure none of these computes is not stated; say that it was not computed.

## Numbers no source carries

`python3 scripts/numbers_not_in_evidence.py --report REPORT --evidence FILE [--evidence FILE ...]`
lists each number in the report that appears in none of the evidence files
(the table, the snapshot): the sum or difference of two table cells, a
generalised rate, a number copied wrong. Citation numbers, links, claim markers,
identifiers and integers of ten or less are not listed. Bind each listed number
to the row it comes from or remove it, and keep the list in the revision notes;
it is a label on the report, never a condition for delivering it. When the
evidence files hold no numbers at all the result says it checked nothing.
