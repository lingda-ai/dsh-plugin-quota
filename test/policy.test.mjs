/**
 * 策略解析：一个坏字段不能让整个预算失效，也不能悄悄把用户的意图改掉。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_POLICY, normalizePolicy, loadPolicy, budgetArmed } from '../lib/policy.js'

test('空输入 → 默认策略，且默认不设金额（不拦任何人）', () => {
  const { policy, warnings } = normalizePolicy(null)
  assert.deepEqual(policy, {
    v: 1,
    currency: 'CNY',
    budget: { period: 'month', amount: null },
    thresholds: { warn: 0.8, limit: 1 },
    action: { atWarn: 'notify', atLimit: 'downgrade', downgradeModel: 'deepseek-v4-flash' },
    sessionCap: null,
  })
  assert.deepEqual(warnings, ['policy-empty'])
  assert.equal(budgetArmed(policy), false, '没设金额等于没开预算')
})

test('合法策略原样保留', () => {
  const { policy, warnings } = normalizePolicy({
    budget: { period: 'day', amount: 5 },
    thresholds: { warn: 0.7, limit: 1.2 },
    action: { atLimit: 'notify' },
    sessionCap: 2,
  })
  assert.equal(policy.budget.period, 'day')
  assert.equal(policy.budget.amount, 5)
  assert.equal(policy.thresholds.warn, 0.7)
  assert.equal(policy.thresholds.limit, 1.2)
  assert.equal(policy.action.atLimit, 'notify')
  assert.equal(policy.sessionCap, 2)
  assert.deepEqual(warnings, [])
  assert.equal(budgetArmed(policy), true)
})

test('金额非法 → 按未设置处理并给出原因（不猜一个数）', () => {
  const { policy, warnings } = normalizePolicy({ budget: { amount: -3 } })
  assert.equal(policy.budget.amount, null)
  assert.ok(warnings.some((w) => w.includes('budget.amount')))
})

test('阈值倒置 / 越界都回退到默认，并说明', () => {
  const inverted = normalizePolicy({ thresholds: { warn: 1.4, limit: 1 } })
  assert.equal(inverted.policy.thresholds.warn, 0.8)
  assert.ok(inverted.warnings.length > 0)

  const tooLow = normalizePolicy({ thresholds: { warn: 0.5, limit: 0.6 } })
  assert.equal(tooLow.policy.thresholds.limit, 1)
})

test('未知枚举值回退，不抛', () => {
  const { policy, warnings } = normalizePolicy({ budget: { period: 'quarter' }, action: { atLimit: 'kill' } })
  assert.equal(policy.budget.period, 'month')
  assert.equal(policy.action.atLimit, 'downgrade')
  assert.equal(warnings.length, 2)
})

test('默认值与显式默认一致（防止两处漂移）', () => {
  const { policy } = normalizePolicy(DEFAULT_POLICY)
  assert.deepEqual(policy.budget, { period: 'month', amount: null })
  assert.deepEqual(policy.thresholds, { warn: 0.8, limit: 1 })
})

test('文件不存在：exists=false 且不报警（没配是正常状态）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-policy-'))
  const loaded = loadPolicy({ path: join(dir, 'nope.json') })
  assert.equal(loaded.exists, false)
  assert.deepEqual(loaded.warnings, [])
  assert.equal(loaded.policy.budget.amount, null)
})

test('坏 JSON：退回默认但明确报警', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-policy-'))
  const path = join(dir, 'policy.json')
  writeFileSync(path, '{ budget: ')
  const loaded = loadPolicy({ path })
  assert.equal(loaded.exists, true)
  assert.equal(loaded.policy.budget.amount, null)
  assert.ok(loaded.warnings[0].includes('不是合法 JSON'))
})
