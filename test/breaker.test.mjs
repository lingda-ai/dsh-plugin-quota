/**
 * 熔断开关：升档立刻、降档要够远（回滞），并且"到线做什么"由策略决定。
 *
 * 这组断言的价值：如果回滞写错，用户会在阈值附近被反复告警/反复换模型，
 * 这是那种"测试不写就一定会发生"的体验缺陷。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { createBreaker, rawLevelOf, actionOf, LEVEL_LIMIT, LEVEL_NONE, LEVEL_WARN } from '../lib/breaker.js'

const policy = {
  action: { atWarn: 'notify', atLimit: 'downgrade', downgradeModel: 'deepseek-v4-flash' },
  thresholds: { warn: 0.8, limit: 1 },
}

test('原始分档：0.79 正常 / 0.8 提醒 / 1.0 到线', () => {
  assert.equal(rawLevelOf(0.79, policy.thresholds), LEVEL_NONE)
  assert.equal(rawLevelOf(0.8, policy.thresholds), LEVEL_WARN)
  assert.equal(rawLevelOf(0.999, policy.thresholds), LEVEL_WARN)
  assert.equal(rawLevelOf(1, policy.thresholds), LEVEL_LIMIT)
  assert.equal(rawLevelOf(2.5, policy.thresholds), LEVEL_LIMIT)
  assert.equal(rawLevelOf(null, policy.thresholds), LEVEL_NONE)
})

test('升档立即生效', () => {
  const breaker = createBreaker({ warn: 0.8, limit: 1 })
  assert.equal(breaker.update(0.1), LEVEL_NONE)
  assert.equal(breaker.update(0.82), LEVEL_WARN)
  assert.equal(breaker.update(1.05), LEVEL_LIMIT)
})

test('降档需要落到阈值的 90% 以下（回滞）', () => {
  const breaker = createBreaker({ warn: 0.8, limit: 1 })
  breaker.update(1.2)
  assert.equal(breaker.level(), LEVEL_LIMIT)

  assert.equal(breaker.update(0.99), LEVEL_LIMIT, '略低于 100% 不退出到线')
  assert.equal(breaker.update(0.95), LEVEL_LIMIT, '仍在 90% 缓冲内')
  assert.equal(breaker.update(0.85), LEVEL_WARN, '落到 90% 以下退回提醒档')

  assert.equal(breaker.update(0.75), LEVEL_WARN, '提醒档不回退到正常（缓冲内）')
  assert.equal(breaker.update(0.6), LEVEL_NONE, '低于 0.8×0.9=0.72 才算正常')
})

test('reset 之后重新从正常开始（换会话/换周期）', () => {
  const breaker = createBreaker({ warn: 0.8, limit: 1 })
  breaker.update(1.5)
  breaker.reset()
  assert.equal(breaker.level(), LEVEL_NONE)
})

test('动作映射：提醒档只通知，到线档按策略降级', () => {
  assert.equal(actionOf(LEVEL_NONE, policy), null)
  assert.deepEqual(actionOf(LEVEL_WARN, policy), { kind: 'warn', level: LEVEL_WARN })
  assert.deepEqual(actionOf(LEVEL_LIMIT, policy), { kind: 'downgrade', level: LEVEL_LIMIT, model: 'deepseek-v4-flash' })
})

test('策略改成只通知时，到线不降级', () => {
  const notifyOnly = { ...policy, action: { ...policy.action, atLimit: 'notify' } }
  assert.equal(actionOf(LEVEL_LIMIT, notifyOnly).kind, 'warn')
})

test('策略缺字段时不崩，退回通知', () => {
  assert.equal(actionOf(LEVEL_LIMIT, null), null)
  assert.equal(actionOf(LEVEL_LIMIT, {}).kind, 'warn')
})
