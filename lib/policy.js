/**
 * 预算策略：从 `~/.dsh/ops/quota/policy.json` 读，改完即生效，不重启。
 *
 * 原则：
 *   1. **读不到就是没配预算**，不是错误。没配就没有任何拦截，用户不该被一个坏文件卡住；
 *   2. 任何字段非法都退回默认值并回报 `warnings`，绝不因为拼错一个数字就整体失效；
 *   3. 策略里不放凭据、不放路径白名单以外的东西。
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const POLICY_SUBDIR = join('.dsh', 'ops', 'quota')

export function defaultPolicyPath() {
  return join(process.env.DSH_HOME ?? homedir(), POLICY_SUBDIR, 'policy.json')
}

export const PERIODS = Object.freeze(['day', 'week', 'month'])
export const ACTIONS = Object.freeze(['notify', 'downgrade'])

export const DEFAULT_POLICY = Object.freeze({
  v: 1,
  currency: 'CNY',
  budget: Object.freeze({ period: 'month', amount: null }),
  thresholds: Object.freeze({ warn: 0.8, limit: 1 }),
  action: Object.freeze({ atWarn: 'notify', atLimit: 'downgrade', downgradeModel: 'deepseek-v4-flash' }),
  sessionCap: null,
})

function num(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function pick(value, allowed, fallback) {
  return allowed.includes(value) ? value : fallback
}

/**
 * 规范化任意输入（文件内容或手写对象）→ 完整策略 + 警告列表。
 * 纯函数，便于断言；不读文件。
 */
export function normalizePolicy(raw) {
  const warnings = []
  const source = raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  if (Object.keys(source).length === 0) warnings.push('policy-empty')

  const budget = source.budget !== null && typeof source.budget === 'object' ? source.budget : {}
  const amount = num(budget.amount)
  if (budget.amount !== undefined && budget.amount !== null && (amount === null || amount <= 0)) {
    warnings.push('budget.amount 必须是正数，已按"未设置"处理')
  }
  const period = pick(budget.period, PERIODS, DEFAULT_POLICY.budget.period)
  if (budget.period !== undefined && period !== budget.period) warnings.push(`budget.period 只支持 ${PERIODS.join(' / ')}`)

  const thresholds = source.thresholds !== null && typeof source.thresholds === 'object' ? source.thresholds : {}
  let warn = num(thresholds.warn) ?? DEFAULT_POLICY.thresholds.warn
  let limit = num(thresholds.limit) ?? DEFAULT_POLICY.thresholds.limit
  if (warn <= 0 || warn > 1) {
    warnings.push('thresholds.warn 必须在 (0,1]，已用默认 0.8')
    warn = DEFAULT_POLICY.thresholds.warn
  }
  if (limit < 1) {
    warnings.push('thresholds.limit 不能小于 1，已用默认 1')
    limit = DEFAULT_POLICY.thresholds.limit
  }
  if (warn >= limit) {
    warnings.push('thresholds.warn 必须小于 limit，已按 0.8 / 1 处理')
    warn = DEFAULT_POLICY.thresholds.warn
    limit = DEFAULT_POLICY.thresholds.limit
  }

  const action = source.action !== null && typeof source.action === 'object' ? source.action : {}
  const atWarn = pick(action.atWarn, ACTIONS, DEFAULT_POLICY.action.atWarn)
  const atLimit = pick(action.atLimit, ACTIONS, DEFAULT_POLICY.action.atLimit)
  if (action.atLimit !== undefined && atLimit !== action.atLimit) warnings.push(`action.atLimit 只支持 ${ACTIONS.join(' / ')}`)
  const downgradeModel = typeof action.downgradeModel === 'string' && action.downgradeModel.length > 0
    ? action.downgradeModel
    : DEFAULT_POLICY.action.downgradeModel

  const sessionCap = num(source.sessionCap)
  if (source.sessionCap !== undefined && source.sessionCap !== null && (sessionCap === null || sessionCap <= 0)) {
    warnings.push('sessionCap 必须是正数，已按"未设置"处理')
  }

  return {
    policy: {
      v: 1,
      currency: typeof source.currency === 'string' && source.currency.length > 0 ? source.currency : DEFAULT_POLICY.currency,
      budget: { period, amount: amount !== null && amount > 0 ? amount : null },
      thresholds: { warn, limit },
      action: { atWarn, atLimit, downgradeModel },
      sessionCap: sessionCap !== null && sessionCap > 0 ? sessionCap : null,
    },
    warnings,
  }
}

/** 读文件；不存在/坏 JSON 都退回默认策略，并把原因放进 warnings。 */
export function loadPolicy(options = {}) {
  const path = options.path ?? defaultPolicyPath()
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    const missing = error && error.code === 'ENOENT'
    const { policy, warnings } = normalizePolicy(null)
    return { policy, warnings: missing ? [] : [`读取策略失败：${error?.message ?? error}`], path, exists: false }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    const { policy } = normalizePolicy(null)
    return { policy, warnings: [`policy.json 不是合法 JSON：${error.message}`], path, exists: true }
  }
  const { policy, warnings } = normalizePolicy(parsed)
  return { policy, warnings, path, exists: true }
}

/** 预算是否可用：没设金额就等于"没开预算"，此时任何拦截都不该发生。 */
export function budgetArmed(policy) {
  return Boolean(policy && policy.budget && Number.isFinite(policy.budget.amount) && policy.budget.amount > 0)
}
