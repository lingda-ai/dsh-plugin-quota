/**
 * 熔断开关：把"花了多少"翻译成"这一档该做什么"。
 *
 * 为什么要有回滞（hysteresis）：
 *   没有它，用量在阈值附近抖动时，用户每次请求都会收到一次警告，
 *   或者模型在 flash / pro 之间来回跳——比不做还烦人。
 *   规则：升档立即生效，降档要落到阈值的 90% 以下才算真的退回来。
 */

export const LEVEL_NONE = 'none'
export const LEVEL_WARN = 'warn'
export const LEVEL_LIMIT = 'limit'

/**
 * 纯函数：给定比值与阈值，返回它落在哪一档（不考虑回滞）。
 */
export function rawLevelOf(ratio, thresholds) {
  if (!Number.isFinite(ratio)) return LEVEL_NONE
  const warn = thresholds?.warn ?? 0.8
  const limit = thresholds?.limit ?? 1
  if (ratio >= limit) return LEVEL_LIMIT
  if (ratio >= warn) return LEVEL_WARN
  return LEVEL_NONE
}

const ORDER = { none: 0, warn: 1, limit: 2 }

/**
 * 带状态机：>= 阈值立即升档；退回需要 ratio 低于「该档阈值 × 0.9」。
 */
export function createBreaker({ warn = 0.8, limit = 1, hysteresis = 0.9 } = {}) {
  const thresholds = { warn, limit }
  let level = LEVEL_NONE

  function update(ratio) {
    const raw = rawLevelOf(ratio, thresholds)
    if (ORDER[raw] >= ORDER[level]) {
      level = raw
      return level
    }
    // 想降档：必须确实落在目标档位阈值之下足够远
    const bound = level === LEVEL_LIMIT ? limit : warn
    if (Number.isFinite(ratio) && ratio < bound * hysteresis) {
      level = raw
    }
    return level
  }

  return {
    level: () => level,
    update,
    /** 会话切换、策略改动、周期滚动后都要清一次，否则旧的"已告警"状态会粘住。 */
    reset: () => {
      level = LEVEL_NONE
    },
    thresholds,
  }
}

/**
 * 决定这一档要做什么：只有 warn 档可选通知，limit 档可选降级。
 * 返回 null 表示"不动"。
 */
export function actionOf(level, policy) {
  if (level === LEVEL_NONE || !policy) return null
  const action = policy.action ?? {}
  // 没写清策略时保守：只提醒，绝不擅自把用户的模型换掉。
  const atWarn = action.atWarn ?? 'notify'
  const atLimit = action.atLimit ?? 'notify'
  if (level === LEVEL_WARN) {
    return atWarn === 'notify' ? { kind: 'warn', level } : null
  }
  if (level === LEVEL_LIMIT) {
    if (atLimit === 'downgrade') {
      return { kind: 'downgrade', level, model: action.downgradeModel ?? null }
    }
    return atLimit === 'notify' ? { kind: 'warn', level } : null
  }
  return null
}
