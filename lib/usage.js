/**
 * 从宿主事件里抽取"这一次调用花了多少"。
 *
 * 只做一件事：session/event → { amount, currency, model, turn, step } | null。
 * 不投影工具、不记时间轴——那是黑匣子的事。航油只关心钱。
 */
import { normalizeUsage } from './rates.js'

const MODEL_EVENTS = new Set(['assistant/message'])

function payloadOf(event) {
  const data = event?.data
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) return data
  return event
}

function toInt(value) {
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6
}

/**
 * @param {object} event - 宿主事件（形状 {type,seq,time,data} 或扁平）
 * @param {ReturnType<import('./rates.js').loadRates>} rates
 * @returns {{amount:number|null, currency:string, model:string|null, turn:number|null, step:number|null,
 *            reason:string|null, tokens:object, saved:number|null} | null}
 */
export function spendOf(event, rates) {
  const type = event?.type
  if (!MODEL_EVENTS.has(type)) return null

  const payload = payloadOf(event)
  const normalized = normalizeUsage(payload?.usage ?? payload?.message?.usage)
  // 无 usage 的尝试不算钱：宁可少记一笔，也不能把一个估计值写进预算
  if (normalized === null || normalized.complete !== true) return null

  const source = payload?.message?.source
  const route = {
    provider: source?.provider ?? payload?.provider ?? null,
    model: source?.model ?? payload?.model ?? null,
  }
  const cost = rates.costOf(normalized, route)

  return {
    // 事件时间：去重键要用它。同一次调用被重复投递时时间相同；
    // 而"同一轮同一步"的两个不同请求（宿主 tracer 里确实出现过）时间不同——
    // 只按 (会话,轮,步) 去重会把真实消耗吞掉，这是真机验证抓到的 bug。
    at: Number.isFinite(event?.time) ? Number(event.time) : null,
    amount: cost.kind === 'known' ? round6(cost.amount) : null,
    currency: cost.currency ?? 'CNY',
    model: route.model,
    turn: toInt(payload?.turn ?? event?.turn),
    step: toInt(payload?.step ?? event?.step),
    reason: cost.kind === 'known' ? null : cost.reason,
    tokens: {
      input: normalized.inputTokens,
      cacheRead: normalized.cacheReadTokens,
      cacheWrite: normalized.cacheWriteTokens,
      output: normalized.outputTokens,
    },
    saved: cost.kind === 'known' ? round6(rates.savedOf(normalized, route) ?? 0) : null,
  }
}

/** 幂等键：同一 (会话, 轮, 步) 的重复上报只算一次。 */
export function spendIdOf(sid, spend) {
  return [sid ?? '', spend?.turn ?? '', spend?.step ?? ''].join('|')
}
