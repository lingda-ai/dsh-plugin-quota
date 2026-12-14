/**
 * @lingda-ai/dsh-plugin-quota —— 航油：预算与熔断。
 *
 * 三件事，边界很清楚：
 *   1. **记**：订阅 session/event，把每一次计费调用累进"本周期已花"（跨会话）；
 *   2. **判**：按 policy.json 的阈值判定当前处于哪一档（正常 / 提醒 / 到线）；
 *   3. **做**：到线时按策略降级模型——通过 `agent/request` waterfall 替换 LlmCallConfig，
 *      这是宿主提供的原生能力（账本 0.1.x 已在线验证），不是我们伪造的拦截。
 *
 * 三条硬约束（与套件其它两件一致）：
 *   - 采集只订阅，不改事件；热路径不抛错；
 *   - 缺服务就降级（没有 webServer 就不提供查询，记账照常）；
 *   - 算不出的金额单独计数，绝不摊进合计。
 */
import { createBook, defaultStatePath } from './lib/book.js'
import { loadPolicy, defaultPolicyPath, budgetArmed } from './lib/policy.js'
import { createBreaker, actionOf, LEVEL_LIMIT, LEVEL_WARN } from './lib/breaker.js'
import { loadRates, defaultPricingPath, normalizeUsage } from './lib/rates.js'
import { spendOf } from './lib/usage.js'
import { rejectUntrusted } from './lib/admission.js'
import { createApi, handleRequest, API_PREFIX } from './lib/route.js'
import { createQuotaTool } from './lib/tool.js'
import { baseName } from './lib/redact.js'

export const name = '@lingda-ai/dsh-plugin-quota'

/** 不强制依赖任何服务：没有 webServer 也照常记账与降级。 */
export const inject = []

const SERVICE_KEY = 'quota'

export function apply(ctx, config = {}) {
  let connection = null
  const policyPath = config.policyPath ?? defaultPolicyPath()
  const rates = loadRates({ pricingPath: config.pricingPath ?? defaultPricingPath() })

  let cachedPolicy = loadPolicy({ path: policyPath })
  let cachedAt = 0
  /** 策略热读：改文件即生效。1 秒缓存，避免每条事件都读盘。 */
  function policyNow() {
    const at = Date.now()
    if (at - cachedAt > 1000) {
      cachedPolicy = loadPolicy({ path: policyPath })
      // 一个只有真机遇得到的问题：降级目标不在价表里，
      // 降级后的花费会整段变成"未知"——面板上看起来像记账坏了。
      // 与其等用户困惑，不如一开始就说清楚。
      const probe = normalizeUsage({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 })
      const target = cachedPolicy.policy?.action?.downgradeModel
      if (target && budgetArmed(cachedPolicy.policy) && rates.costOf(probe, { model: target }).kind === 'unknown') {
        cachedPolicy = {
          ...cachedPolicy,
          warnings: [...cachedPolicy.warnings, `降级目标 ${target} 不在价表里，降级后的花费会记为未知`],
        }
      }
      cachedAt = at
    } else if (cachedAt === 0) {
      cachedAt = at
    }
    return cachedPolicy
  }

  const book = createBook({
    statePath: config.statePath ?? defaultStatePath(),
    period: cachedPolicy.policy.budget.period,
    currency: cachedPolicy.policy.currency,
    retentionDays: config.retentionDays,
    flushMs: config.flushMs,
  })

  const breakers = new Map()
  let downgrades = 0
  let storageError = null

  function breakerOf(sid) {
    let breaker = breakers.get(sid)
    if (breaker === undefined) {
      const { policy } = policyNow()
      breaker = createBreaker({ warn: policy.thresholds.warn, limit: policy.thresholds.limit })
      breakers.set(sid, breaker)
    }
    return breaker
  }

  // ---- 采集 ---------------------------------------------------------------
  const onEvent = (session, event) => {
    try {
      const sid = session?.id
      if (typeof sid !== 'string' || sid.length === 0) return
      const spend = spendOf(event, rates)
      if (spend === null) return
      const result = book.add(sid, spend)
      if (result.added) {
        const cwd = session?.header?.cwd
        const title = session?.title
        if (typeof cwd === 'string' || typeof title === 'string') {
          book.annotate(sid, {
            cwdName: typeof cwd === 'string' ? baseName(cwd) : undefined,
            title: typeof title === 'string' ? title.slice(0, 60) : undefined,
          })
        }
      }
      const { policy } = policyNow()
      if (budgetArmed(policy)) {
        const ratio = policy.budget.amount > 0 ? result.total.amount / policy.budget.amount : null
        breakerOf(sid).update(ratio)
      }
    } catch (error) {
      storageError = error instanceof Error ? error.message : String(error)
    }
  }

  if (typeof ctx.on === 'function') ctx.on('session/event', onEvent)

  // ---- 决策：到线降级 -----------------------------------------------------
  const onRequest = async (payload, next) => {
    let current
    try {
      current = await next()
    } catch (error) {
      throw error // 上游失败照常冒泡，这里不替它报错
    }
    try {
      const { policy } = policyNow()
      if (!budgetArmed(policy)) return current
      const sid = payload?.agent?.session?.id
      if (typeof sid !== 'string' || sid.length === 0) return current

      const state = book.snapshot(policy)
      const ratio = state.ratio
      const level = breakerOf(sid).update(ratio)
      const action = actionOf(level, policy)
      if (!action || action.kind !== 'downgrade' || !action.model) return current
      // 已经是降级模型就别再动：避免把用户的显式选择覆盖成默认值
      if (current?.model === action.model) return current
      downgrades += 1
      return { ...current, model: action.model }
    } catch {
      // 任何判断失败都退回原配置：宁可超预算，也不能让请求崩掉
      return current
    }
  }

  if (typeof ctx.on === 'function') ctx.on('agent/request', (payload, next) => onRequest(payload, next))

  // 0.3 的运行时 ctx.inject([...], cb) 只对调用时已存在的服务生效，晚到的
  // webServer / tools 不会触发回调。改为监听服务注册事件，按名称晚绑定。
  const watch = (serviceName, handler) => {
    let last = null
    try {
      const current = typeof ctx.get === 'function' ? ctx.get(serviceName) : null
      if (current) { last = current; handler(current) }
    } catch {}
    if (typeof ctx.on === 'function') {
      const off = ctx.on('internal/service', (changed, value) => {
        if (changed !== serviceName || !value || value === last) return
        last = value
        handler(value)
      })
      if (typeof ctx.effect === 'function') ctx.effect(() => off)
    }
  }

  // ---- 读面：HTTP（面板用） ------------------------------------------------
  const api = createApi({ book, policyLoader: () => ({ ...policyNow(), warnings: policyNow().warnings }) })
  const route = {
    kind: 'prefix',
    path: API_PREFIX,
    handler: (req, res) => {
      if (rejectUntrusted(req, res, connection)) return
      return handleRequest(api, req, res)
    },
  }

  watch('connection', (value) => { connection = value })
  watch('webServer', (webServer) => {
    if (!webServer || typeof webServer.register !== 'function') return
    const dispose = webServer.register(route)
    if (typeof ctx.effect === 'function') ctx.effect(() => () => { try { dispose?.() } catch {} })
  })

  // ---- 读面：工具（Agent 用） ----------------------------------------------
  // 注意：cordis 里没有 inject 就不能取 ctx.tools（会抛 "cannot get property tools without inject"）。
  // 套 try 吞掉的结果是"插件装上了、工具却不存在"——0.1.2 真机就是栽在这里。
  const tool = createQuotaTool({
    snapshot: () => book.snapshot(policyNow().policy),
    policyOf: () => policyNow().policy,
  })
  const mountTools = (inner) => {
    const registry = inner.tools ?? (typeof inner.get === 'function' ? inner.get('tools') : null)
    if (registry && typeof registry.register === 'function') registry.register(tool)
  }
  watch('tools', (registry) => {
    if (registry && typeof registry.register === 'function') registry.register(tool)
  })

  // ---- 服务暴露：给同进程其它插件只读用 ------------------------------------
  try {
    if (typeof ctx.provide === 'function' && !ctx.get?.(SERVICE_KEY)) {
      ctx.provide(SERVICE_KEY, {
        snapshot: () => book.snapshot(policyNow().policy),
        policy: () => policyNow().policy,
        diagnostics: () => ({
          statePath: book.statePath,
          policyPath,
          policyExists: cachedPolicy.exists,
          warnings: cachedPolicy.warnings,
          downgrades,
          storageError,
          ratesAsOf: rates.asOf ?? null,
        }),
      })
    }
  } catch {
    /* 重复装配（HMR）时 provide 会抛，忽略 */
  }

  // ---- 卸载 ---------------------------------------------------------------
  const cleanup = () => {
    try {
      book.close()
    } catch {}
    breakers.clear()
  }
  if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
  else if (typeof ctx.on === 'function') ctx.on('dispose', cleanup)

  return {
    snapshot: () => book.snapshot(policyNow().policy),
    diagnostics: () => ({ statePath: book.statePath, policyPath, downgrades, storageError }),
    __test: { LEVEL_WARN, LEVEL_LIMIT },
  }
}
