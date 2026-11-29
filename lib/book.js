/**
 * 航油的账：**周期预算**的累计与预测。
 *
 * 与黑匣子的分工：
 *   - 黑匣子回答"这一次会话每一步花了多少"（明细，按会话）；
 *   - 航油回答"这个周期还能花多少"（汇总，按天/周/月，跨会话）。
 *
 * 三个设计取舍：
 *   1. 状态是**快照文件**，不是流水：一次写一个 JSON，避免每次调用都追加磁盘；
 *   2. 跨周期自动滚动：换月/换日时把旧总量清零，只保留按天桶（供趋势与预测）；
 *   3. 金额未知的调用单独计数，**不摊进合计**——合计偏低必须能被看见。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

export const QUOTA_SUBDIR = join('.dsh', 'ops', 'quota')

export function defaultStatePath() {
  return join(process.env.DSH_HOME ?? homedir(), QUOTA_SUBDIR, 'state.json')
}

const DAY = 86400000

/** 周期起止：本地时区为界，用户看到的"今天/本月"就是本地今天/本月。 */
export function periodRangeOf(period, now = Date.now()) {
  const date = new Date(now)
  if (period === 'day') {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
    return { key: dayKeyOf(start), start, end: start + DAY }
  }
  if (period === 'week') {
    const weekday = (date.getDay() + 6) % 7 // 周一为一周开始
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate() - weekday).getTime()
    return { key: `W${dayKeyOf(start)}`, start, end: start + 7 * DAY }
  }
  const start = new Date(date.getFullYear(), date.getMonth(), 1).getTime()
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 1).getTime()
  return { key: dayKeyOf(start).slice(0, 7), start, end }
}

export function dayKeyOf(at) {
  const d = new Date(at)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day}`
}

function round6(value) {
  return Math.round(value * 1e6) / 1e6
}

function emptyTotal(currency = 'CNY') {
  return { amount: 0, currency, calls: 0, unknown: 0 }
}

function emptyState(period, now, currency) {
  const range = periodRangeOf(period, now)
  return {
    v: 1,
    currency,
    period: { kind: period, key: range.key, start: range.start, end: range.end },
    total: emptyTotal(currency),
    buckets: {},
    sessions: {},
    saved: { amount: 0, currency },
    meta: { updatedAt: now, events: 0, deduped: 0, rolledOverAt: null },
  }
}

/**
 * @param {{statePath?: string, period?: string, currency?: string, now?: () => number,
 *          retentionDays?: number, flushMs?: number, maxSeen?: number, maxSessions?: number}} options
 */
export function createBook(options = {}) {
  const statePath = options.statePath ?? defaultStatePath()
  const now = options.now ?? (() => Date.now())
  const retentionDays = options.retentionDays ?? 120
  const flushMs = options.flushMs ?? 400
  const maxSeen = options.maxSeen ?? 20000
  const maxSessions = options.maxSessions ?? 500

  let period = options.period ?? 'month'
  let currency = options.currency ?? 'CNY'
  let state = emptyState(period, now(), currency)
  const seen = new Set()
  let dirty = false
  let timer = null

  function load() {
    let text
    try {
      text = readFileSync(statePath, 'utf8')
    } catch {
      return
    }
    try {
      const parsed = JSON.parse(text)
      if (!parsed || parsed.v !== 1) return
      state = parsed
      period = parsed?.period?.kind ?? period
      currency = parsed?.currency ?? currency
      // 结构性兜底：缺失的分支补空，不让一个旧文件把后续计算变成 NaN
      state.total = state.total ?? emptyTotal(currency)
      state.buckets = state.buckets ?? {}
      state.sessions = state.sessions ?? {}
      state.saved = state.saved ?? { amount: 0, currency }
      state.meta = state.meta ?? { updatedAt: now(), events: 0, deduped: 0 }
    } catch {
      /* 坏文件当没有：宁可丢历史统计，也不能让插件启动失败 */
    }
  }

  function rollover() {
    const range = periodRangeOf(period, now())
    if (state.period?.key === range.key) return false
    const previous = state.period?.key ?? null
    state.period = { kind: period, key: range.key, start: range.start, end: range.end }
    state.total = emptyTotal(currency)
    state.sessions = {}
    state.saved = { amount: 0, currency }
    state.meta = { ...(state.meta ?? {}), rolledOverAt: previous }
    dirty = true
    return true
  }

  function prune() {
    const cutoff = now() - retentionDays * DAY
    for (const [key, bucket] of Object.entries(state.buckets)) {
      const at = Date.parse(`${key}T00:00:00`)
      if (Number.isFinite(at) && at < cutoff) delete state.buckets[key]
    }
  }

  function scheduleFlush() {
    dirty = true
    if (flushMs <= 0) return flush()
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, flushMs)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function flush() {
    if (!dirty) return false
    try {
      mkdirSync(dirname(statePath), { recursive: true })
      state.meta.updatedAt = now()
      const text = JSON.stringify(state)
      const tmp = `${statePath}.tmp`
      writeFileSync(tmp, text, 'utf8')
      renameSync(tmp, statePath)
      dirty = false
      return true
    } catch {
      /* 写失败：保留 dirty，下次再试。绝不让采集路径抛错。 */
      return false
    }
  }

  /**
   * 记一次调用。
   * 去重键含事件时间：同一次调用的重复投递时间相同会被折叠，
   * 而同轮同步的两个请求时间不同，必须各记一笔。
   * @returns {{added:boolean, total:object, overLimit:boolean, unknown:boolean}}
   */
  function add(sid, spend) {
    const at = now()
    rollover()
    state.meta.events += 1

    const key = [sid ?? '', spend?.turn ?? '', spend?.step ?? '', spend?.at ?? ''].join('|')
    if (seen.has(key)) {
      state.meta.deduped += 1
      scheduleFlush()
      return { added: false, total: state.total, overLimit: false, unknown: false }
    }
    if (seen.size > maxSeen) seen.clear()
    seen.add(key)

    const dayKey = dayKeyOf(at)
    state.buckets[dayKey] = state.buckets[dayKey] ?? { amount: 0, calls: 0, unknown: 0, currency }

    const amount = spend?.amount
    const unknown = !(typeof amount === 'number' && Number.isFinite(amount))

    state.total.calls += 1
    state.buckets[dayKey].calls += 1
    if (unknown) {
      state.total.unknown += 1
      state.buckets[dayKey].unknown += 1
    } else {
      state.total.amount = round6(state.total.amount + amount)
      state.buckets[dayKey].amount = round6(state.buckets[dayKey].amount + amount)
      if (Number.isFinite(spend?.saved) && spend.saved > 0) {
        state.saved.amount = round6((state.saved.amount ?? 0) + spend.saved)
      }
    }

    if (typeof sid === 'string' && sid.length > 0) {
      const entry = state.sessions[sid] ?? { amount: 0, calls: 0, unknown: 0, lastAt: null, cwdName: null }
      entry.calls += 1
      entry.lastAt = at
      if (unknown) entry.unknown += 1
      else entry.amount = round6(entry.amount + amount)
      state.sessions[sid] = entry
      const ids = Object.keys(state.sessions)
      if (ids.length > maxSessions) {
        ids.sort((a, b) => (state.sessions[a].lastAt ?? 0) - (state.sessions[b].lastAt ?? 0))
        for (const drop of ids.slice(0, ids.length - maxSessions)) delete state.sessions[drop]
      }
    }

    prune()
    scheduleFlush()
    return { added: true, total: state.total, unknown, overLimit: false }
  }

  /** 会话的工作区名与标题：只留目录名，不留绝对路径。 */
  function annotate(sid, { cwdName, title } = {}) {
    const entry = state.sessions[sid]
    if (!entry) return
    if (cwdName && !entry.cwdName) entry.cwdName = cwdName
    if (title && !entry.title) entry.title = title
    dirty = true
  }

  /**
   * 只读视图：面板与 API 唯一入口。
   * 预测只在"已过足够时间"时给：周期刚开始时按 1 小时用量外推是误导。
   */
  function snapshot(policy) {
    rollover()
    const range = periodRangeOf(period, now())
    const at = now()
    const elapsed = Math.max(0, at - range.start)
    const duration = Math.max(1, range.end - range.start)
    const elapsedRatio = Math.min(1, elapsed / duration)
    const spent = state.total.amount ?? 0
    const limit = policy?.budget?.amount ?? null
    const ratio = Number.isFinite(limit) && limit > 0 ? spent / limit : null

    // 前 3% 的时间不外推：一天里第一个小时估整月必然离谱
    const canForecast = elapsedRatio > 0.03
    const forecast = canForecast
      ? {
        projected: round6(spent / elapsedRatio),
        daysLeft: Math.max(0, Math.round((range.end - at) / DAY)),
        dailyRate: round6(spent / Math.max(1, elapsed / DAY)),
      }
      : null

    const days = Object.entries(state.buckets)
      .filter(([key]) => key >= dayKeyOf(range.start))
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([key, bucket]) => ({ day: key, ...bucket }))

    return {
      v: 1,
      currency: state.currency,
      period: { ...state.period, kind: period, key: range.key, start: range.start, end: range.end },
      total: { ...state.total, currency: state.currency },
      saved: { ...state.saved, currency: state.currency },
      limit: Number.isFinite(limit) ? limit : null,
      ratio,
      remaining: Number.isFinite(limit) ? round6(Math.max(0, limit - spent)) : null,
      forecast,
      days,
      sessions: Object.entries(state.sessions)
        .map(([sid, entry]) => ({ sid, ...entry }))
        .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0))
        .slice(0, 20),
      meta: { ...state.meta, now: at, statePath },
    }
  }

  function close() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    flush()
  }

  load()
  rollover()
  return { add, annotate, snapshot, flush, close, statePath, setPeriod: (value) => { period = value; rollover() } }
}
