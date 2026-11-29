/**
 * 费率：与账本同源，四档计价，未知即未知。
 *
 * 为什么把价表抄一份而不是依赖 @lingda-ai/dsh-plugin-ledger：
 *   1. 市场收录要求"自包含单包、可安装"，跨包强依赖会让"只装黑匣子"失败；
 *   2. 但口径必须一致——两个插件对同一会话报出两个数，是信任级事故。
 *   所以：**数字抄自账本内置价表（同一官方页面、同一抓取日）**，并优先读账本写的
 *   `~/.dsh/ledger/pricing.json`（文件契约，不是代码依赖）。用户改价只有一处。
 *
 * 单位：本文件内部一律"元 / token"。用户写的 pricing.json 是"元 / 百万 tokens"。
 * 表里没有的模型 → unknown(no-rate)，显示"—"，绝不用 0 或均值冒充。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const M = 1e-6

/** 与账本 lib/pricing-table.js 同源同值（官方页面 2026-11-19）。 */
const FLASH = Object.freeze({ input: 1 * M, output: 2 * M, cacheRead: 0.02 * M, cacheWrite: 0 })
const PRO = Object.freeze({ input: 3 * M, output: 6 * M, cacheRead: 0.025 * M, cacheWrite: 0 })

export const BUILTIN_RATES = Object.freeze({
  'deepseek-v4-flash': FLASH,
  'deepseek-v4-pro': PRO,
  'deepseek-chat': FLASH,
  'deepseek-reasoner': FLASH,
  'deepseek-flash': FLASH,
  'deepseek-pro': PRO,
})

export const BUILTIN_AS_OF = '2026-11-19'
export const BUILTIN_SOURCE = 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing'

const REQUIRED = ['input', 'output', 'cacheRead', 'cacheWrite']

export function defaultPricingPath() {
  return join(homedir(), '.dsh', 'ledger', 'pricing.json')
}

/** 归一化 usage：缺字段与 0 是两件事，用 complete 表达。 */
export function normalizeUsage(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const num = (value) => (Number.isFinite(value) ? Number(value) : null)
  const usage = {
    inputTokens: num(raw.inputTokens) ?? 0,
    outputTokens: num(raw.outputTokens) ?? 0,
    cacheReadTokens: num(raw.cacheReadTokens) ?? 0,
    cacheWriteTokens: num(raw.cacheWriteTokens) ?? 0,
  }
  // 至少有一个真实数字，且没有脏值（字符串、NaN）：两种情况才算完整。
  // 注意这里用的是 **usage 字段名**，不是费率字段名——两套名字混用会让 complete 永远 false。
  const FIELDS = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens']
  const present = FIELDS.some((field) => Number.isFinite(raw[field]))
  const clean = FIELDS.every(
    (field) => raw[field] === undefined || raw[field] === null || Number.isFinite(raw[field]),
  )
  usage.complete = present && clean
  return usage
}

/**
 * 读账本写的费率覆盖文件。整条生效或整条拒绝：缺一档就不认这个模型，
 * 因为"旧价补新价"算出来的数既不是旧价也不是新价。
 */
export function parsePricingFile(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch {
    return { kind: 'invalid', reason: 'json-error', rates: {}, rejected: [] }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return { kind: 'invalid', reason: 'not-object', rates: {}, rejected: [] }
  }
  const table = doc.models !== null && typeof doc.models === 'object' && !Array.isArray(doc.models) ? doc.models : doc
  const rates = {}
  const rejected = []
  for (const [model, value] of Object.entries(table)) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      rejected.push({ model, reason: 'not-object' })
      continue
    }
    const missing = REQUIRED.filter((field) => !Number.isFinite(value[field]))
    if (missing.length > 0) {
      rejected.push({ model, reason: 'fields-missing', missing })
      continue
    }
    rates[model] = {
      input: value.input * M,
      output: value.output * M,
      cacheRead: value.cacheRead * M,
      cacheWrite: value.cacheWrite * M,
    }
  }
  return {
    kind: 'ok',
    rates,
    rejected,
    asOf: typeof doc.asOf === 'string' ? doc.asOf : null,
    source: typeof doc.source === 'string' ? doc.source : null,
    currency: typeof doc.currency === 'string' ? doc.currency : null,
  }
}

/**
 * @param {{pricingPath?: string|null, readFile?: (p:string)=>string}} [options]
 */
export function loadRates(options = {}) {
  const path = options.pricingPath === undefined ? defaultPricingPath() : options.pricingPath
  const readFile = options.readFile ?? ((p) => readFileSync(p, 'utf8'))

  let rates = { ...BUILTIN_RATES }
  let meta = { kind: 'builtin', asOf: BUILTIN_AS_OF, source: BUILTIN_SOURCE, currency: 'CNY', rejected: [], error: null }

  if (typeof path === 'string' && path.length > 0) {
    try {
      const parsed = parsePricingFile(readFile(path))
      if (parsed.kind === 'ok' && Object.keys(parsed.rates).length > 0) {
        rates = { ...rates, ...parsed.rates }
        meta = {
          kind: 'file',
          asOf: parsed.asOf,
          source: parsed.source ?? `file:${path}`,
          currency: parsed.currency ?? 'CNY',
          rejected: parsed.rejected,
          error: null,
        }
      } else if (parsed.kind === 'invalid') {
        meta = { ...meta, error: parsed.reason, rejected: parsed.rejected ?? [] }
      }
    } catch (error) {
      const code = error && error.code ? String(error.code) : 'read-failed'
      // 文件不存在是常态（用户没改过价），不算错误
      if (code !== 'ENOENT') meta = { ...meta, error: code }
    }
  }

  function rateFor(provider, model) {
    if (typeof model !== 'string' || model.length === 0) return null
    if (provider && rates[`${provider}/${model}`]) return rates[`${provider}/${model}`]
    return rates[model] ?? (provider ? rates[`${provider}/*`] ?? null : null)
  }

  /** @returns {{kind:'known',amount:number,currency:string,parts:object}|{kind:'unknown',reason:string}} */
  function costOf(usage, route) {
    if (!usage) return { kind: 'unknown', reason: 'no-usage' }
    if (!usage.complete) return { kind: 'unknown', reason: 'usage-incomplete' }
    const rate = rateFor(route?.provider ?? null, route?.model ?? null)
    if (!rate) return { kind: 'unknown', reason: 'no-rate' }
    const parts = {
      input: usage.inputTokens * rate.input,
      output: usage.outputTokens * rate.output,
      cacheRead: usage.cacheReadTokens * rate.cacheRead,
      cacheWrite: usage.cacheWriteTokens * rate.cacheWrite,
    }
    const amount = parts.input + parts.output + parts.cacheRead + parts.cacheWrite
    return { kind: 'known', amount, parts, currency: meta.currency ?? 'CNY' }
  }

  /** 缓存省下的钱：命中部分若按未缓存输入价计，会多花多少。费率未知时为 null。 */
  function savedOf(usage, route) {
    if (!usage || !usage.complete) return null
    const rate = rateFor(route?.provider ?? null, route?.model ?? null)
    if (!rate) return null
    const delta = rate.input - rate.cacheRead
    if (!Number.isFinite(delta) || delta <= 0) return null
    return usage.cacheReadTokens * delta
  }

  return { costOf, savedOf, meta, rateFor }
}
