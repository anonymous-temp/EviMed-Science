# Regimen Comparison Reference

Use `scripts/compare_regimen.py` whenever an off-label assessment compares
dosing, frequency, daily amount, maximum dose, route, or duration against one
or more product label regimens. Quantities, unit conversions, intervals,
daily totals, and condition thresholds are computed deterministically from
structured fields—never by mental arithmetic or prose pattern matching.

## Command

```bash
python3 scripts/compare_regimen.py --input regimen-input.json --output regimen-comparison.json
```

Save `regimen-comparison.json` in the deliverable directory as a work file and
take the `dose`, `frequency`, `route`, and `duration` verdicts for
`mcp__evimed__offlabel_evidence_packet` (`action: compile`, `labelComparisons`)
from its output.

## Structured Input Schema

Extract the ordered regimen and every relevant label regimen from the retrieved
label text. Attach the verbatim label passage (`sourceQuote`, verified with
`mcp__evimed__locate_quote`) to every label regimen and, where distinct, to
individual label fields. Omit unknown fields rather than guessing them.
Include applicable titration and maintenance passages even when they give only
dose adjustment steps. Record an administration frequency only where the label
specifies it for that regimen. The interval between dose increases is a
titration interval and does not describe how often each dose is taken.

```json
{
  "ordered": {
    "singleDose": { "amount": 500, "unit": "mg" },
    "frequency": { "timesPerDay": 3 },
    "route": "oral",
    "duration": { "amount": 6, "unit": "months" },
    "population": "adult",
    "phase": null
  },
  "labelRegimens": [
    {
      "id": "adult-initial-1",
      "evidenceId": "nmpa-label-1",
      "jurisdiction": "China (NMPA)",
      "labelVersion": "2024-01-15",
      "population": "adult",
      "phase": "initial",
      "sourceQuote": "成人初始剂量为每次500mg，每日2次，随餐服用。",
      "singleDose": { "amount": 500, "unit": "mg", "sourceQuote": "每次500mg" },
      "frequency": { "timesPerDay": 2, "sourceQuote": "每日2次" },
      "route": { "value": "oral", "sourceQuote": "随餐服用" }
    },
    {
      "id": "adult-initial-2",
      "evidenceId": "nmpa-label-1",
      "jurisdiction": "China (NMPA)",
      "labelVersion": "2024-01-15",
      "population": "adult",
      "phase": "initial",
      "sourceQuote": "或每次850mg，每日1次。",
      "singleDose": { "amount": 850, "unit": "mg" },
      "frequency": { "timesPerDay": 1 },
      "route": "oral"
    },
    {
      "id": "adult-titration",
      "evidenceId": "nmpa-label-1",
      "jurisdiction": "China (NMPA)",
      "labelVersion": "2024-01-15",
      "population": "adult",
      "phase": "titration",
      "sourceQuote": "根据疗效和耐受性，每周将每日剂量增加500mg。"
    },
    {
      "id": "adult-maximum",
      "evidenceId": "nmpa-label-1",
      "jurisdiction": "China (NMPA)",
      "labelVersion": "2024-01-15",
      "population": "adult",
      "phase": "maximum",
      "sourceQuote": "最大推荐剂量为每日2550mg。",
      "maxDailyDose": { "amount": 2550, "unit": "mg", "sourceQuote": "最大推荐剂量为每日2550mg" },
      "route": "oral"
    },
    {
      "id": "adult-high-dose-tid",
      "evidenceId": "nmpa-label-1",
      "jurisdiction": "China (NMPA)",
      "labelVersion": "2024-01-15",
      "population": "adult",
      "phase": "maintenance",
      "sourceQuote": "每日剂量超过2000mg时，可分3次随餐服用。",
      "condition": {
        "field": "dailyDose",
        "operator": ">",
        "amount": 2000,
        "unit": "mg",
        "sourceQuote": "每日剂量超过2000mg时"
      },
      "frequency": { "timesPerDay": 3, "sourceQuote": "可分3次随餐服用" },
      "route": "oral"
    }
  ]
}
```

### Supported Field Shapes

- **Quantities (`singleDose`, `dailyDose`, `maxSingleDose`, `maxDailyDose`)**:
  - Ordered values require exact `{ "amount": number, "unit": string }`.
  - Label `singleDose` and `dailyDose` accept either exact `amount` or range `{ "min"?: number, "max"?: number, "unit": string }`.
  - Exact rational conversions cover mass (`kg`, `g`, `mg`, `µg`/`μg`/`ug`/`mcg`, `ng`), volume (`L`, `mL`, `µL`/`μL`/`uL`/`mcl`), molar (`mol`, `mmol`, `µmol`), activity (`MIU`, `kIU`, `IU`/`U`), equivalents (`Eq`, `mEq`), and per-basis composites (`mg/kg`, `g/kg`, `µg/kg`, `mg/m2`, `g/m2`, `IU/kg`). Incompatible or unknown units never convert and return `unclear`.
- **Frequency (`frequency`)**:
  - Per-day: `{ "timesPerDay": number }` (or label range `{ "minTimesPerDay"?: number, "maxTimesPerDay"?: number }`).
  - Interval: `{ "interval": number, "intervalUnit": "minutes" | "hours" | "days" | "weeks" }` (or label range `minInterval` / `maxInterval`), converted exactly via `24 / interval_hours`.
- **Duration (`duration`)**:
  - Exact `{ "amount": number, "unit": string }` or label range `{ "min"?, "max"?, "unit" }`.
  - Exact conversions within `hours`/`days`/`weeks` and within `months`/`years`. Cross-family checks use conservative `[28, 31]` days/month and `[365, 366]` days/year bounds; boundary overlaps yield `unclear`.
- **Route (`route`)**:
  - Canonical structured codes (e.g. `oral`/`po`, `intravenous`/`iv`, `intramuscular`/`im`, `subcutaneous`/`sc`, `inhalation`, `topical`, `sublingual`, `rectal`, `ophthalmic`, `transdermal`, `intrathecal`). Label regimens may pass a list (`{ "values": ["iv", "im"] }`).
- **Condition (`condition`, optional on label regimens)**:
  - `{ "field": "dailyDose" | "singleDose" | "frequency" | "duration", "operator": ">" | ">=" | "<" | "<=" | "==", "amount": number, "unit"?: string, "sourceQuote"?: string }`.
  - A conditional label regimen applies only when its threshold evaluates `true` on the ordered regimen.
- **Population and phase**:
  - Supply `population` (e.g. `adult`, `pediatric`) and `phase` (e.g. `initial`, `maintenance`, `titration`, `loading`, `maximum`) as structured strings. A `maximum` regimen supplies upper bounds across phases for the matching population.

## Verdicts and Mapping to `labelComparisons`

Each of the six comparator dimensions (`singleDose`, `frequency`, `dailyAmount`, `maximum`, `route`, `duration`) returns one of:

- `match`: exact equality or containment within an applicable label bound. A `dailyAmount` match can coexist with an `unclear` frequency when the label gives only the daily amount. A coupled regimen match requires a supported schedule when the order specifies one.
- `mismatch`: outside all applicable label values/ranges or exceeds a maximum. A frequency mismatch requires explicit applicable schedules that all exclude the ordered frequency.
- `within-range-but-different-schedule`: the computed daily amount equals a labelled daily amount or lies inside the labelled daily range and the applicable label schedule differs. This verdict is used for `dailyAmount`.
- `unclear`: ordered or label value is missing, units are incompatible, a conditional regimen cannot be evaluated, or a calendar duration boundary overlaps.

For frequency, an explicit schedule admitting the order on any applicable row
gives `match`. If there is no such match, an applicable dosing row with missing
or unusable frequency leaves the frequency `unclear`. A row with an unresolved
condition likewise leaves the comparison `unclear` if its frequency is
unspecified, unusable, or admits the order. Maximum-only rows and rows ruled out
by population, phase, or a false condition do not supply frequency evidence.

Read `labelComparisonGuidance` from `regimen-comparison.json` when populating `labelComparisons` for `mcp__evimed__offlabel_evidence_packet` (`action: compile`):

- Copy `labelComparisonGuidance.<axis>.status` (`match`, `mismatch`, or `unclear`) for `dose`, `frequency`, `route`, and `duration`.
- Never report `frequency` as `match` because `dailyAmount` is within bounds or equals a label total under a different schedule.
- In the worked example above (`500 mg` three times daily = `1,500 mg/day` for `6 months`), `frequency` is `unclear` because the titration row leaves the schedule unspecified. The `>2,000 mg/day` condition evaluates `false` at this dose. If the order explicitly specifies the initial phase, `frequency` is `mismatch` against the applicable initial schedules of `2/day` and `1/day`.
