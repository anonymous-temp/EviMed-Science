/** Scientific agreement is evaluated independently from serialized bytes.
 * Missing values, incompatible units and absent tolerances never imply success. */
export const RESULT_R_REPLAY_METHOD_KINDS = Object.freeze({
  'design.analytic':'design_analytic', 'comparator.evalue':'evalue', 'design.simulate':'design_simulation',
  'design.assurance':'assurance', 'accrual.poisson_gamma':'accrual_forecast', 'comparator.map_prior':'map_prior',
  'evidence.pool': 'pool_evidence',
  'evidence.reconstruct_km': 'reconstruct_km',
  'evidence.network': 'network_meta',
  'evidence.dose_response': 'dose_response_meta',
  'evidence.shrinkage': 'effect_shrinkage',
  'design.grid': 'design_grid',
  'design.procova': 'procova',
  'design.confirmatory': 'design_confirmatory',
  'design.dose': 'design_dose',
  'design.bayesian': 'design_bayesian',
  'design.win_ratio': 'design_win_ratio',
  'comparator.negative_control': 'negative_control_comparator',
  'comparator.tipping_point': 'tipping_point',
  'comparator.bias_analysis': 'bias_analysis',
  'comparator.borrowing': 'borrowing_prior',
  'population.scenario': 'generate_population',
  'population.literature': 'literature_population',
  'patients.continuous': 'generate_patients_continuous',
  'patients.binary': 'generate_patients_binary',
  'patients.time_to_event': 'generate_patients',
  'patients.longitudinal': 'generate_patients_longitudinal',
  'patients.progression': 'generate_progression',
});
export const RESULT_REPLAY_METHODS = Object.freeze(["meta.dl", "meta.re", "faers.signals", "bibliometric.network", "mr.power", "mr.overlap_bias", "review.consistency", ...Object.keys(RESULT_R_REPLAY_METHOD_KINDS)]);

/** @param {any} before @param {any} after */
export function compareResultNumbers(before, after) {
  /** @param {any[]} values */
  const valid = values => Array.isArray(values) && values.length <= 10000 && values.every(item => item
    && typeof item.key === "string" && item.key.length > 0 && item.key.length <= 512 && Number.isFinite(item.value)
    && (item.unit === undefined || typeof item.unit === "string")
    && [item.absoluteTolerance, item.relativeTolerance].every(value => value === undefined || Number.isFinite(value) && value >= 0))
    && new Set(values.map(item => item.key)).size === values.length;
  if (!valid(before) || !valid(after)) throw new Error("Invalid machine-readable scientific values.");
  /** @type {Map<string, any>} */
  const left = new Map(before.map((/** @type {any} */ item) => [item.key, item]));
  /** @type {Map<string, any>} */
  const right = new Map(after.map((/** @type {any} */ item) => [item.key, item]));
  const values = [];
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(key); const b = right.get(key);
    if (!a || !b) { values.push({ key, status: "missing", before: a?.value ?? null, after: b?.value ?? null }); continue; }
    if ((a.unit ?? "") !== (b.unit ?? "")) { values.push({ key, status: "incompatible-unit", before: a.value, after: b.value }); continue; }
    const absoluteDifference = Math.abs(b.value - a.value);
    // The frozen original names acceptable tolerances. A rerun cannot enlarge
    // its own allowance to turn a discrepancy into an agreement.
    const tolerance = Math.max(a.absoluteTolerance ?? 0, (a.relativeTolerance ?? 0) * Math.abs(a.value));
    values.push({ key, unit: a.unit ?? null, before: a.value, after: b.value, absoluteDifference, tolerance,
      status: a.value === b.value ? "identical" : absoluteDifference <= tolerance ? "within-tolerance" : "changed" });
  }
  return { status: !values.length ? "not-assessed" : values.every(item => item.status === "identical") ? "identical"
    : values.every(item => ["identical", "within-tolerance"].includes(item.status)) ? "within-tolerance" : "changed",
  values, scientificApplicability: "not_assessed" };
}
