/**
 * Isolated GEO module-scope route handling, tool grants, notice injection, and
 * read-filter enforcement extracted out of the shared `evimed-run-policy` core.
 *
 * Moved from `plugins/run-policy.mjs` (F4 / P4 move-only decomposition).
 *
 * @module @evimed/dsh-socket/src/run/geoModuleScope
 */

import { MCP_TOOL_PREFIX } from '@evimed/domain'
import { injectContext } from '@evimed/harness-port'
import { selectedGeoInputReadAllowed } from '../runPolicy.mjs'

/**
 * Reset turn-scoped GEO native route grants when a turn boundary is crossed.
 * @param {Record<string, any>} entry
 * @param {any} agent
 * @param {(agent: any, allowed: Iterable<string>) => boolean} applyRootNarrowing
 */
export function resetNativeGeoScope(entry, agent, applyRootNarrowing) {
  if (!entry.nativeGeoContextRef && !entry.nativeGeoModuleScope && !entry.nativeGeoGrantOrphaned) return
  entry.nativeGeoContextRef = null
  entry.nativeGeoAnalysisRead = null
  entry.nativeGeoModuleScope = null
  entry.nativeGeoModuleTold = false
  entry.nativeGeoGrantOrphaned = false
  entry.nativeCapability = undefined
  entry.inlineCapabilities.clear()
  applyRootNarrowing(agent, [])
}

/**
 * Adopt authenticated GEO module-scope or analysis/signal read grants from a
 * native route snapshot for an open-domain conversation.
 * @param {Record<string, any>} entry
 * @param {any} agent
 * @param {Record<string, any>} selected
 * @param {string} capabilityId
 * @param {(agent: any, allowed: Iterable<string>) => boolean} applyRootNarrowing
 */
export function adoptNativeGeoScope(entry, agent, selected, capabilityId, applyRootNarrowing) {
  entry.nativeGeoContextRef = /^gpc_[a-f0-9]{64}$/.test(selected.route.geoContextRef ?? '') ? selected.route.geoContextRef : null
  entry.nativeGeoAnalysisRead = null
  entry.nativeGeoModuleScope = null
  const moduleScope = selected.route.geoModuleScope
  if (!entry.nativeManagedDispatch && capabilityId === 'open-domain-answer' && !entry.nativeGeoContextRef
    && moduleScope && Object.keys(moduleScope).length === 3 && moduleScope.version === 1
    && moduleScope.rootSessionId === entry.sessionId && /^[A-Za-z0-9_-]{1,128}$/.test(moduleScope.geoProjectId ?? '')) {
    entry.nativeGeoModuleScope = moduleScope
    applyRootNarrowing(agent, [`${MCP_TOOL_PREFIX}geo_read`, `${MCP_TOOL_PREFIX}geo_write`])
  }
  const generalized = selected.route.geoInputRead
  const legacy = selected.route.geoAnalysisRead
  const read = generalized ?? (legacy && typeof legacy === 'object' && Object.keys(legacy).length === 1 ? { referenceId: legacy.referenceId, what: 'analysis' } : null)
  if (!entry.nativeManagedDispatch && capabilityId === 'open-domain-answer' && entry.nativeGeoContextRef
    && read && typeof read === 'object' && Object.keys(read).length === 2 && ['analysis', 'signal'].includes(read.what)
    && read.referenceId === entry.nativeGeoContextRef && (!generalized || !legacy)) {
    entry.nativeGeoAnalysisRead = { referenceId: read.referenceId, what: read.what }
    applyRootNarrowing(agent, [`${MCP_TOOL_PREFIX}geo_read`])
  }
}

/**
 * Deliver the once-per-turn GEO native module notice before a root step.
 * @param {Record<string, any>} entry
 * @param {any} agent
 * @param {string} pluginName
 */
export function injectNativeGeoModuleNotice(entry, agent, pluginName) {
  if (!entry.nativeGeoModuleScope || entry.nativeGeoModuleTold || !agent) return
  injectContext(agent, '这是当前循证 GEO 项目的原生对话。通过 geo_read 查看资料、geo_write 写回项目；文件不替代项目记录。只完成用户本次范围，不因保存资料、锁题或已有结果启动诊断、发布或持续监测。普通短任务直接完成并回复，无须专业报告。', pluginName)
  entry.nativeGeoModuleTold = true
}

/**
 * Enforce the bound GEO read filter when a root open-domain turn holds a
 * scoped `geo_read` grant. Returns a deny decision or null.
 * @param {Record<string, any>} entry
 * @param {Record<string, any>} call
 * @returns {{ allow: false, code: string, reason: string } | null}
 */
export function enforceNativeGeoReadPolicy(entry, call) {
  if (call.sessionId === entry.sessionId && entry.nativeGeoAnalysisRead && !entry.nativeManagedDispatch && !entry.nativeCapability
    && call.name === `${MCP_TOOL_PREFIX}geo_read` && !selectedGeoInputReadAllowed(call.args, entry.nativeGeoAnalysisRead)) {
    return { allow: false, code: 'geo_read_filter_invalid', reason: '请读取本次已选择的内容，使用绑定的 planContextRef 和分页参数。' }
  }
  return null
}
