/**
 * Startup self-check.
 *
 * Hidden knowledge: "is the DSH in this deployment still the one we were built
 * against". DSH renames and repackages freely before its first tagged release,
 * and the dangerous half of that is not the half that errors — a renamed event
 * still registers, the listener simply never fires, and a gate that never fires
 * is a gate that passes everything. So this plugin does not check that a name
 * exists; it drives a real tool through the pipeline and asserts both the
 * policy seam and the observation seam actually fired.
 *
 * Failure is graded. A sandbox that cannot enforce is an engineering boundary
 * that does not hold, so the process does not start. A gate seam missing or
 * silent turns off what reads it, and only that (N13, 2026-12-11): until then
 * one renamed seam upstream stopped every conversation, the ones with nothing
 * medical in them included. It is said on every run as a degraded line.
 *
 * @module @evimed/dsh-socket/plugins/seam-probe
 */

import { SEAMS, bundleSeamGaps, configSchema, onSessionStart, probeSeams } from '@evimed/harness-port'

const Schema = await configSchema()

export const name = 'evimed-seam-probe'

export const inject = [...SEAMS.services.required]

/**
 * @typedef {object} Config
 * @property {'full'|'partial'} requiredEnforcement
 * @property {string} dshVersion
 */

export const Config = Schema.object({
  // A hosted container must have a working Landlock backend or `bash` fails
  // closed while the runtime still looks healthy. A laptop on macOS gets
  // Seatbelt, which reports `partial`, and refusing to start there would make
  // the local profile unusable for the sake of a guarantee it cannot give.
  //
  // So the default is `partial` and hosted says `full` out loud. It used to be
  // the other way round, and the cost was paid by everyone the bundle was not
  // built for: an ordinary Linux box or a Mac could not start the composition
  // at all, on a line nobody had chosen for them.
  //
  // This is not a weakening. The control plane computes
  // `production ? 'full' : 'partial'` (config.mjs) and writes the field
  // explicitly into every patch it generates (dshProfilePatch.mjs), so this
  // default is only ever reached when there is no control plane — which is the
  // case where refusing to start protects nothing and prevents everything.
  requiredEnforcement: Schema.union(['full', 'partial']).default('partial')
    .description('Minimum sandbox enforcement. Hosted deployments set full; a local profile may set partial.'),
  // Written by the image build. Empty skips the check, which is what a
  // development checkout wants.
  dshVersion: Schema.string().default('')
    .description('The DSH version the image installed. A deployment pinning a different one must say so here.'),
})

/**
 * @param {any} ctx
 * @param {Config} config
 * @returns {Promise<void>}
 */
export async function apply(ctx, config) {
  const result = await probeSeams(ctx, {
    ...(config.dshVersion ? { dshVersion: config.dshVersion } : {}),
    requiredEnforcement: config.requiredEnforcement,
  })
  if (result.fatal.length) {
    throw new Error(`evimed: startup self-check failed — ${result.fatal.join('; ')}`)
  }
  const diagnostics = ctx.get('evimedDiagnostics')
  for (const line of result.gaps) diagnostics?.degrade?.(`seam gap: ${line}; what reads it is off for this runtime`)
  for (const line of result.degraded) diagnostics?.degrade?.(line)
  // The agent half of what pinned bundles rely on (`SEAMS.bundleSeams`) exists only once an agent does: asked of the first
  // one, and said once.
  let asked = false
  ctx.effect?.(() => onSessionStart(ctx, (agent) => {
    if (asked || !agent) return
    asked = true
    for (const gap of bundleSeamGaps(agent)) ctx.get('evimedDiagnostics')?.degrade?.(`optional seam missing: ${gap} (a pinned bundle reads it)`)
  }))
}
