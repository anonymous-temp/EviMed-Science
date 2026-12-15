/** Exercise the native idle admission order. Maintenance latches wake before
 * any synchronous claim, including a batch of pending next-step messages.
 * @param {any} ctx @param {any} agent @param {number} turn @param {any[]} inputs @param {AbortSignal} [signal] */
export async function admit(ctx, agent, turn, inputs, signal = AbortSignal.timeout(2000)) {
  const messages = inputs.length ? inputs : [{ source: { kind: 'plugin' }, content: [] }]
  let done
  agent.status = 'idle'
  agent.inbox = { nextStep: messages.slice(0, -1), nextTurn: messages.slice(-1) }
  agent.runMaintenance = (/** @type {Function} */ job) => (done = job(signal))
  ctx.emit('agent/inbox/inserted', { agent, message: messages.at(-1) })
  await done
  agent.status = 'running'
  agent.inbox = { nextStep: [], nextTurn: [] }
  for (const message of messages) ctx.emit('agent/inbox/claimed', { agent, message, turn })
}
