/**
 * quota_query：让 Agent 在动手之前先问一句"我还有多少额度"。
 *
 * 为什么值得做一个工具而不是只做面板：
 *   面板要人去看；而"这笔活预计很贵，要不要先降级"是 Agent 该自己判断的事。
 *   工具返回的是**事实 + 建议**，不是命令——它决定怎么做，我们只把数和线摆出来。
 *
 * 契约与账本的 ledger_query 一致：{name, description, parameters, output, execute}。
 */

function money(amount, currency) {
  if (!Number.isFinite(amount)) return '未设置'
  return `${amount.toFixed(4)} ${currency}`
}

export function createQuotaTool({ snapshot, policyOf }) {
  return {
    name: 'quota_query',
    description:
      '查询本轮预算周期的额度使用情况：已花多少、还剩多少、按当前速度预计周期结束会到多少、'
      + '以及到线时插件会做什么（通知或降级）。预算未配置时明确说明"未设置"，不给出估算。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
      required: [],
    },
    output: {
      schema: { type: 'string' },
      render(_args, value) {
        return [{ type: 'text', text: String(value) }]
      },
    },
    async execute() {
      const state = snapshot()
      const policy = policyOf()
      const lines = []
      const periodLabel = state.period.kind === 'day' ? '今日' : state.period.kind === 'week' ? '本周' : '本月'

      lines.push(`${periodLabel}（${state.period.key}）`)
      if (state.limit === null) {
        lines.push(`预算：未设置——当前不做任何限制。已花 ${money(state.total.amount, state.currency)}，${state.total.calls} 次调用。`)
        lines.push('若要启用：在 ~/.dsh/ops/quota/policy.json 写 {"budget":{"period":"month","amount":20}}。')
      } else {
        const used = money(state.total.amount, state.currency)
        const limit = money(state.limit, state.currency)
        const pct = state.ratio === null ? '—' : `${(state.ratio * 100).toFixed(1)}%`
        lines.push(`已用 ${used} / ${limit}（${pct}），剩余 ${money(state.remaining, state.currency)}`)
        lines.push(`调用 ${state.total.calls} 次；缓存已省 ${money(state.saved.amount, state.currency)}`)
        if (state.forecast) {
          lines.push(`按当前速度预计周期结束 ${money(state.forecast.projected, state.currency)}（日均 ${money(state.forecast.dailyRate, state.currency)}，剩 ${state.forecast.daysLeft} 天）`)
          if (state.forecast.projected > state.limit) lines.push('注意：按这个速度会用超。')
        }
        const atLimit = policy.action?.atLimit === 'downgrade'
          ? `降级到 ${policy.action.downgradeModel ?? '低阶模型'}`
          : '只通知不拦截'
        lines.push(`到线动作：${atLimit}（阈值 ${Math.round((policy.thresholds.warn ?? 0.8) * 100)}% 时提醒）`)
      }

      if (state.total.unknown > 0) {
        lines.push(`其中 ${state.total.unknown} 次调用费率未知，未计入合计——真实花费可能更高。`)
      }
      if (state.sessions.length > 0) {
        const top = state.sessions[0]
        lines.push(`本周期最贵的会话：${top.sid.slice(0, 18)} ${money(top.amount, state.currency)}（${top.calls} 次）`)
      }
      return lines.join('\n')
    },
  }
}
