# Product evidence for selection and evaluation

## Coverage

Before describing what labels contain or lack, open every retrieved label for the ingredient or product and read its contraindications (【禁忌】) and other relevant sections before scoring, resolving any inline cross-references (such as “参见【禁忌】”) rather than truncating a quotation at the pointer. Match each text to its identifier, jurisdiction and version. Flag inaccessible or partial records separately. For an absence claim, check the complete texts and say only “not found in the labels read” followed by their identifiers. If none could be checked, report the question as unverified.

## Product identity

Support each product's indication with its own applicable label or registration record, matching the approval identifier, formulation and jurisdiction. A shared ingredient or another manufacturer's approval cannot establish that indication. Mark it unverified for each product without direct support.

## Adjustment ranges

For each renal or hepatic adjustment row, give the label's measure and units or classification, full range with inclusive or exclusive boundaries, and action for each band. Include the lower limit of any adjustment, contraindication boundaries and any separate dialysis instructions. Preserve distinctions among contraindicated, use discouraged and evidence unavailable. Mark gaps explicitly and never extend a dose into an uncovered range. When a dose-reduction threshold comes from a trial or a label's dosage section without a lower cutoff, check precautions, contraindications and the trial's exclusion criteria and state the lower stop boundary or exclusion cutoff beside the threshold—or mark it as unverified when absent from the sources read. Before delivering, give the label's bands and the report table's bands as structured rows (measure, unit, bounds with inclusivity, action category, quote) to `python3 scripts/compare_bands.py`; correct every `missing-band`, `boundary-mismatch`, `action-mismatch` and `extra-band` it lists, and state the label gaps it reports as uncovered ranges.

## Economic scope

Check the user's scope before comparing costs. If excluded, keep economic inputs out of the decision table, scoring and ranking. If a supplied rubric still requires them, flag the conflict and leave that domain unassessed without reweighting. Use only attributed user inputs or dated external evidence matched to the decision jurisdiction. Identify scenario assumptions and verify which pricing rules applied on the decision date. Keep superseded or mismatched prices out of the current comparison. Give the compiler the decision date and each price's own date, with the date a later decision (a disqualified supplier, a replaced tender or listing) ended it as `priceSupersededOn` or `supersededOn`; such a price leaves economics unresolved. Report it as dated history, never as the current price.
