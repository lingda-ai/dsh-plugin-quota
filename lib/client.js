/**
 * @lingda-ai/dsh-plugin-quota —— Client 半（右侧栏「航油」tab）
 *
 * 形态同黑匣子：宿主把 client.js 原样拼成 classic script，不能有 import/export，
 * 只允许一次 window.__ModuleLoader__.load()。
 *
 * 读法：同源 `GET /dsh-quota/api?state=1`，Host 只读投影，浏览器不落盘。
 * 布局硬约束：右栏最窄 300px；所有数字列定宽，长文本省略。
 */

window.__ModuleLoader__.load({
  id: '@lingda-ai/dsh-plugin-quota',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const ID = '@lingda-ai/dsh-plugin-quota'
    const KIND = 'quota.fuel'
    const API = '/dsh-quota/api'

    const C = {
      t1: '#1f2733',
      t2: '#5a6472',
      t3: '#64707f',
      t4: '#8a93a0',
      hair: '#eef1f5',
      green: '#2f7d64',
      amber: '#c98a12',
      red: '#b4453c',
      track: '#f0f3f7',
      fill: '#2f6feb',
      fillWarn: '#c98a12',
      fillOver: '#b4453c',
    }

    const DICT = {
      zh: {
        title: '航油',
        guideDesc: '预算与熔断：还能花多少、按现在的速度会不会超、到线怎么办',
        loading: '正在读额度…',
        refresh: '刷新',
        periodDay: '今日',
        periodWeek: '本周',
        periodMonth: '本月',
        used: '已用',
        remaining: '剩余',
        noBudget: '本周期还没设预算',
        noBudgetBody: '不设预算就不拦任何人——这是默认。想开预算，写一个文件即可，改完立刻生效。',
        noBudgetHint: '~/.dsh/ops/quota/policy.json　例：{"budget":{"period":"month","amount":20}}',
        forecast: '按当前速度，周期结束约 {v}',
        forecastOver: '按这个速度会用超',
        forecastEarly: '刚开始，还看不出趋势',
        calls: '{n} 次调用',
        saved: '缓存已省 {v}',
        kCalls: '调用次数',
        kSaved: '缓存已省',
        kPolicy: '到线策略',
        policyDowngrade: '降级',
        policyNotify: '只提醒',
        times: '{n} 次',
        unknown: '{n} 次费率未知，未计入',
        actionDowngrade: '到线后：降级到 {model}（不打断会话）',
        actionNotify: '到线后：只提醒，不拦截',
        warnAt: '到 {p}% 先提醒',
        days: '本周期日消耗',
        sessions: '最贵的会话',
        noSessions: '本周期还没有会话',
        errTitle: '额度读不出来',
        emptyTitle: '还没有消耗',
        emptyBody: '发一条消息就开始计。数据只记金额与次数，不记内容。',
        footNote: '只记金额与次数，不记对话内容；配置在 ~/.dsh/ops/quota/policy.json，改完即生效',
        notConfigured: '未设预算',
        config: '配置',
      },
      en: {
        title: 'Fuel',
        guideDesc: 'Budget and breaker: how much is left, whether you will overshoot, what happens at the limit',
        loading: 'Reading budget…',
        refresh: 'Refresh',
        periodDay: 'Today',
        periodWeek: 'This week',
        periodMonth: 'This month',
        used: 'Used',
        remaining: 'Left',
        noBudget: 'No budget for this period',
        noBudgetBody: 'Without a budget nothing is limited — that is the default. To enable, write one file; it applies immediately.',
        noBudgetHint: '~/.dsh/ops/quota/policy.json　e.g. {"budget":{"period":"month","amount":20}}',
        forecast: 'At this rate the period ends near {v}',
        forecastOver: 'At this rate you will overshoot',
        forecastEarly: 'Too early to project',
        calls: '{n} calls',
        saved: 'cache saved {v}',
        kCalls: 'Calls',
        kSaved: 'Cache saved',
        kPolicy: 'At limit',
        policyDowngrade: 'Downgrade',
        policyNotify: 'Notify only',
        times: '{n}x',
        unknown: '{n} calls unpriced, excluded',
        actionDowngrade: 'At the limit: downgrade to {model} (session continues)',
        actionNotify: 'At the limit: notify only',
        warnAt: 'warn at {p}%',
        days: 'Daily spend',
        sessions: 'Costliest sessions',
        noSessions: 'No sessions this period',
        errTitle: 'Budget unavailable',
        emptyTitle: 'Nothing spent yet',
        emptyBody: 'Send one message to start. Only amounts and counts are recorded.',
        footNote: 'Amounts and counts only, never conversation content. Policy lives in ~/.dsh/ops/quota/policy.json and applies immediately.',
        notConfigured: 'no budget',
        config: 'Config',
      },
    }

    let T = DICT.zh

    function getService(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') return ctx.get(name) ?? null
        return (ctx && ctx[name]) ?? null
      } catch {
        return null
      }
    }

    // 语言策略：跟随宿主，中文兜底。
    // 1) localStorage 显式覆盖（运维/调试用，优先级最高）
    // 2) 宿主 locale 服务快照（0.2.x 的 ctx.locale.getSnapshot().active，用户在设置里切语言即生效）
    // 3) <html lang>（宿主会把当前语言同步到文档上）
    // 4) navigator.language（浏览器语言）
    // 5) 都判不出来 → 中文（套件主用户是中国团队）
    // 只支持 zh / en 两本字典，其它语种一律回落英文，避免中文正文混进日/法界面。
    function serviceOf(ctx, name) {
      try {
        if (ctx && typeof ctx.get === 'function') {
          const value = ctx.get(name)
          if (value) return value
        }
      } catch { /* 服务未注册 */ }
      try { return (ctx && ctx[name]) || null } catch { return null }
    }

    function hostLocaleId(ctx) {
      const svc = serviceOf(ctx, 'locale')
      if (!svc) return ''
      try {
        if (typeof svc.getSnapshot === 'function') {
          const snap = svc.getSnapshot()
          if (snap && (snap.active || snap.id)) return String(snap.active || snap.id)
        }
        if (typeof svc.id === 'string') return svc.id
        if (typeof svc.getLocale === 'function') {
          const value = svc.getLocale()
          if (typeof value === 'string') return value
          if (value && value.id) return String(value.id)
        }
      } catch { /* 快照读失败就往下走 */ }
      return ''
    }

    function pickLocale(id) {
      if (!id) return ''
      return /^zh/i.test(id) ? 'zh' : 'en'
    }

    function detectLocale(ctx) {
      let override = ''
      try {
        for (const key of ['dsh.locale', 'dsh-locale', 'locale']) {
          const value = localStorage.getItem(key)
          if (value) { override = value; break }
        }
      } catch { override = '' }
      if (override) return pickLocale(override)

      const host = hostLocaleId(ctx)
      if (host) return pickLocale(host)

      let docLang = ''
      try { docLang = (document.documentElement && document.documentElement.lang) || document.lang || '' } catch { docLang = '' }
      if (docLang) return pickLocale(docLang)

      let navLang = ''
      try { navLang = navigator.language || '' } catch { navLang = '' }
      if (navLang) return pickLocale(navLang)

      return 'zh'
    }

    // 宿主切语言不必重开页面：订阅 locale 变更 → 重算 T → 通知已挂载的面板重渲染
    const localeListeners = new Set()
    function useLocaleTick() {
      const [, setTick] = useState(0)
      useEffect(() => {
        const listener = () => setTick((n) => n + 1)
        localeListeners.add(listener)
        return () => { localeListeners.delete(listener) }
      }, [])
    }

    function followHostLocale(ctx) {
      const svc = serviceOf(ctx, 'locale')
      if (!svc || typeof svc.subscribe !== 'function') return
      const refresh = () => {
        T = DICT[detectLocale(ctx)] || DICT.zh
        for (const listener of [...localeListeners]) {
          try { listener() } catch { /* 面板已卸载 */ }
        }
      }
      try {
        ctx.effect(() => svc.subscribe(refresh), 'locale: follow host locale')
      } catch {
        const off = svc.subscribe(refresh)
        if (typeof off === 'function' && typeof ctx.on === 'function') ctx.on('dispose', off)
      }
    }
    function money(amount, currency) {
      if (!Number.isFinite(amount)) return null
      const symbol = currency === 'CNY' ? '¥' : currency === 'USD' ? '$' : ''
      const abs = Math.abs(amount)
      // 预算这种整数不该显示成 ¥20.0：要么 ¥20.00，要么不带小数；
      // 0 也不要写成 ¥0.0000，那是"没数据"的观感而不是"没花钱"
      if (abs === 0) return symbol + '0.00'
      const digits = abs >= 100 ? 0 : abs >= 1 ? 2 : 4
      return symbol + amount.toFixed(digits)
    }

    function periodLabel(kind) {
      return kind === 'day' ? T.periodDay : kind === 'week' ? T.periodWeek : T.periodMonth
    }

    function fillOf(ratio) {
      if (!Number.isFinite(ratio)) return C.fill
      if (ratio >= 1) return C.fillOver
      if (ratio >= 0.8) return C.fillWarn
      return C.fill
    }
    // #endregion

    async function getJson(query, signal) {
      const response = await fetch(API + '?' + query, { signal, headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error('HTTP ' + response.status)
      const data = await response.json()
      if (!data || data.ok !== true) throw new Error((data && data.error) || '查询失败')
      return data
    }

    function Meter(props) {
      const ratio = props.ratio
      const width = Number.isFinite(ratio) ? Math.max(0, Math.min(100, ratio * 100)) : 0
      return h('div', { style: { position: 'relative', height: 8, borderRadius: 4, background: C.track, overflow: 'hidden' } },
        h('i', {
          style: {
            display: 'block', height: '100%', width: width + '%',
            background: fillOf(ratio), borderRadius: 4, transition: 'width .3s ease',
          },
        }),
        props.warn !== null && Number.isFinite(props.warn)
          ? h('i', {
            title: '提醒线 ' + Math.round(props.warn * 100) + '%',
            style: {
              position: 'absolute', top: 0, bottom: 0, width: 1,
              left: Math.min(99, Math.round(props.warn * 100)) + '%', background: 'rgba(31,39,51,.28)',
            },
          })
          : null,
      )
    }

    function Bar(props) {
      const max = props.max > 0 ? props.max : 1
      return props.rows.length === 0
        ? h('div', { style: { fontSize: 11, color: C.t3, padding: '4px 0' } }, T.noSessions)
        : h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: 4, height: 46, paddingTop: 6 } },
          props.rows.map((row) => h('div', {
            key: row.day,
            title: row.day + ' ' + (money(row.amount, row.currency) || '—'),
            style: { flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', gap: 3 },
          },
          h('i', {
            style: {
              display: 'block', width: '100%', borderRadius: 2,
              height: Math.max(2, Math.round((Math.max(0, row.amount) / max) * 34)) + 'px',
              background: row.unknown > 0 && row.amount === 0 ? C.amber : '#b9c6da',
            },
          }),
          h('span', { style: { fontSize: 9, color: C.t4 } }, row.day.slice(5)),
          )))
    }

    function Panel(props) {
      useLocaleTick()
      const [data, setData] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      const [tick, setTick] = useState(0)
      const alive = useRef(true)

      useEffect(() => () => { alive.current = false }, [])

      useEffect(() => {
        const controller = new AbortController()
        setLoading(true)
        getJson('state=1', controller.signal)
          .then((payload) => {
            if (!alive.current) return
            setData(payload)
            setError(null)
            setLoading(false)
          })
          .catch((cause) => {
            if (cause && cause.name === 'AbortError') return
            if (!alive.current) return
            setError(cause.message || '读取失败')
            setLoading(false)
          })
        return () => controller.abort()
      }, [tick])

      const refresh = useCallback(() => setTick((n) => n + 1), [])

      const head = h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px 8px',
          borderBottom: '1px solid ' + C.hair,
        },
      },
      h('span', { style: { fontSize: 13, fontWeight: 600, color: C.t1, whiteSpace: 'nowrap' } }, T.title),
      h('span', {
        style: {
          fontSize: 10.5, color: C.t3, border: '1px solid #e1e6ee', borderRadius: 999,
          padding: '1px 7px', whiteSpace: 'nowrap',
        },
      }, data ? periodLabel(data.period.kind) + ' · ' + data.period.key : '—'),
      h('button', {
        type: 'button',
        onClick: refresh,
        style: {
          marginLeft: 'auto', border: '1px solid #d8dee7', background: '#fff',
          borderRadius: 7, padding: '3px 9px', fontSize: 11.5, color: C.t2, cursor: 'pointer',
        },
      }, T.refresh),
      )

      let body
      if (loading && !data) {
        body = h('div', { style: { padding: '16px 14px', fontSize: 11.5, color: C.t3 } }, T.loading)
      } else if (error) {
        body = h('div', { style: { padding: '16px 14px' } },
          h('div', { style: { fontSize: 13, fontWeight: 600, color: C.t1, marginBottom: 6 } }, T.errTitle),
          h('div', { style: { fontSize: 11.5, color: C.t2, lineHeight: 1.7 } }, error))
      } else if (data) {
        const limit = data.limit
        const hasBudget = Number.isFinite(limit) && limit > 0
        const spentText = money(data.total.amount, data.currency) || '—'
        const limitText = hasBudget ? money(limit, data.currency) : T.notConfigured
        const policy = data.policy || {}
        const warn = policy.thresholds ? policy.thresholds.warn : null
        const maxDay = (data.days || []).reduce((max, row) => Math.max(max, row.amount || 0), 0)

        const action = policy.action && policy.action.atLimit === 'downgrade'
          ? T.actionDowngrade.replace('{model}', policy.action.downgradeModel || '—')
          : T.actionNotify

        body = h('div', null,
          // 主数字
          h('div', { style: { padding: '12px 14px 0' } },
            h('div', { style: { display: 'flex', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 11, color: C.t3 } }, T.used),
              h('span', { style: { fontSize: 22, fontWeight: 600, color: C.t1, fontVariantNumeric: 'tabular-nums' } }, spentText),
              h('span', { style: { fontSize: 11.5, color: C.t4 } }, '/ ' + limitText),
            ),
            hasBudget
              ? h('div', { style: { marginTop: 8 } },
                h(Meter, { ratio: data.ratio, warn }),
                h('div', { style: { display: 'flex', justifyContent: 'space-between', marginTop: 5, fontSize: 10.5, color: C.t3 } },
                  h('span', null, T.remaining + ' ' + (money(data.remaining, data.currency) || '—')),
                  h('span', null, T.warnAt.replace('{p}', String(Math.round((warn ?? 0.8) * 100)))),
                ))
              : h('div', {
                style: {
                  marginTop: 10, padding: '9px 10px', background: '#f6f8fb',
                  borderLeft: '2px solid ' + C.t3, borderRadius: '0 8px 8px 0',
                  fontSize: 11, lineHeight: 1.7, color: C.t2,
                },
              },
              h('b', { style: { color: C.t1 } }, T.noBudget),
              h('br'),
              T.noBudgetBody,
              h('div', { style: { marginTop: 6, fontFamily: 'ui-monospace, monospace', fontSize: 10.5, color: C.t3 } }, T.noBudgetHint),
              ),
          ),

          (data.policyWarnings || []).length > 0
            ? h('div', {
              style: {
                margin: '0 14px', padding: '7px 9px', background: '#fdf7ec',
                borderLeft: '2px solid ' + C.amber, borderRadius: '0 8px 8px 0',
                fontSize: 10.5, lineHeight: 1.65, color: C.t2,
              },
            },
            h('b', { style: { color: C.amber } }, '策略提示：'),
            data.policyWarnings.join('；'))
            : null,

          // 三格：卡片化，等高，标签在上、数字在下（原来三行文字盒子高低不齐）
          h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, padding: '12px 14px 4px' } },
            [
              [T.kCalls, String(data.total.calls ?? 0), C.t1, null],
              [T.kSaved, money(data.saved.amount, data.currency) || '—', C.green, null],
              [
                T.kPolicy,
                hasBudget
                  ? (policy.action && policy.action.atLimit === 'downgrade' ? T.policyDowngrade : T.policyNotify)
                  : '—',
                data.total.unknown > 0 ? C.amber : C.t1,
                hasBudget && policy.action && policy.action.atLimit === 'downgrade'
                  ? ('→ ' + (policy.action.downgradeModel || '—'))
                  : (data.total.unknown > 0 ? T.unknown.replace('{n}', String(data.total.unknown)) : null),
              ],
            ].map(([label, value, color, hint], index) => h('div', {
              key: index,
              style: {
                display: 'flex', flexDirection: 'column', minHeight: 64, minWidth: 0,
                background: '#fff', border: '1px solid #e9edf3', borderRadius: 10, padding: '9px 10px',
              },
            },
            h('div', { style: { fontSize: 10.5, color: C.t3, marginBottom: 4, whiteSpace: 'nowrap' } }, label),
            h('div', {
              style: {
                fontSize: 16, fontWeight: 600, color, lineHeight: 1.2,
                fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap',
                overflow: 'hidden', textOverflow: 'ellipsis',
              },
            }, value),
            hint
              ? h('div', {
                style: {
                  marginTop: 'auto', paddingTop: 4, fontSize: 10, color: C.t4, lineHeight: 1.45,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                },
                title: hint,
              }, hint)
              : h('div', { style: { marginTop: 'auto' } }))),
          ),

          // 预测
          h('div', { style: { padding: '10px 14px 0', fontSize: 11, color: C.t3 } },
            data.forecast
              ? (data.forecast.projected > (hasBudget ? limit : Infinity)
                ? h('span', { style: { color: C.red } },
                  T.forecast.replace('{v}', money(data.forecast.projected, data.currency) || '—') + ' · ' + T.forecastOver)
                : T.forecast.replace('{v}', money(data.forecast.projected, data.currency) || '—'))
              : T.forecastEarly),

          // 日柱
          (data.days || []).length > 0
            ? h('div', { style: { padding: '10px 14px 0' } },
              h('div', { style: { fontSize: 11, fontWeight: 600, color: C.t1, borderTop: '1px solid ' + C.hair, paddingTop: 8 } }, T.days),
              h(Bar, { rows: data.days.slice(-7), max: maxDay }))
            : null,

          // 会话榜
          (data.sessions || []).length > 0
            ? h('div', { style: { padding: '10px 14px 4px' } },
              h('div', { style: { fontSize: 11, fontWeight: 600, color: C.t1, borderTop: '1px solid ' + C.hair, paddingTop: 8 } }, T.sessions),
              data.sessions.slice(0, 5).map((item) => h('div', {
                key: item.sid,
                style: { display: 'flex', gap: 8, padding: '5px 0', alignItems: 'baseline' },
              },
              h('span', {
                style: {
                  flex: 1, minWidth: 0, fontSize: 11.5, color: C.t2,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                },
                title: item.sid,
              }, item.title || item.cwdName || item.sid.slice(0, 16)),
              h('span', { style: { fontSize: 10.5, color: C.t4, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
                T.times.replace('{n}', String(item.calls ?? 0))),
              h('span', { style: { fontSize: 11.5, color: C.t1, fontVariantNumeric: 'tabular-nums', minWidth: 52, textAlign: 'right' } },
                money(item.amount, data.currency) || '—'),
              )))
            : null,
        )
      }

      const foot = h('div', {
        style: { padding: '10px 14px 12px', fontSize: 10.5, lineHeight: 1.65, color: C.t4 },
      }, T.footNote)

      return h('div', { style: { display: 'flex', flexDirection: 'column', minHeight: 0 } }, head, body, foot)
    }

    function makeTitle() {
      return function Title() {
        useLocaleTick()
        return h('span', { style: { fontSize: 12, fontWeight: 600, color: C.t1 } }, T.title)
      }
    }

    function apply(ctx) {
      if (!ctx) return
      T = DICT[detectLocale(ctx)] || DICT.zh
      followHostLocale(ctx)

      const tabs = getService(ctx, 'sidebarRightTabs')
      const slots = getService(ctx, 'slots')
      let disposers = []

      if (tabs && typeof tabs.register === 'function') {
        try {
          disposers.push(tabs.register({
            id: ID,
            kind: KIND,
            title: () => T.title,
            priority: 'extension',
            keepMounted: false,
            guide: [{ id: 'quota.open', order: 50, title: () => T.title, description: () => T.guideDesc }],
          }))
        } catch (error) {
          console.warn('[quota] 右栏 tab 登记失败：', error)
        }
      }

      if (slots && typeof slots.inject === 'function' && typeof slots.register === 'function') {
        try {
          disposers.push(slots.inject('sidebar.right.pane.tab', () =>
            slots.register({ name: 'sidebar.right.pane.tab', key: ID }, Panel)))
          disposers.push(slots.inject('sidebar.right.pane.tab.title', () =>
            slots.register({ name: 'sidebar.right.pane.tab.title', key: ID }, makeTitle())))
        } catch (error) {
          console.warn('[quota] 面板挂载失败：', error)
        }
      }

      const cleanup = () => {
        for (const dispose of disposers) {
          try {
            dispose && dispose()
          } catch {}
        }
        disposers = []
      }
      if (typeof ctx.effect === 'function') ctx.effect(() => cleanup)
      else if (typeof ctx.on === 'function') ctx.on('dispose', cleanup)
    }

    return {
      inject: ['sidebarRightTabs'],
      apply,
      __test: { money, periodLabel, fillOf, detectLocale, hostLocaleId, pickLocale, DICT, apply },
    }
  },
})
