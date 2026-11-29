/**
 * 采集与隐私：航油的落盘文件里只该有金额、次数、会话标识与目录名。
 * 对话文本、代码、绝对路径一个都不该出现。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBook } from '../lib/book.js'
import { spendOf } from '../lib/usage.js'
import { loadRates } from '../lib/rates.js'

const rates = loadRates({ pricingPath: null })

function modelEvent({ input = 1000, cacheRead = 4000, output = 200, model = 'deepseek-v4-flash', turn = 1, step = 1 }) {
  return {
    type: 'assistant/message',
    time: 1000,
    data: {
      turn,
      step,
      message: {
        model,
        source: { provider: 'deepseek', model },
        // 真实宿主事件里的 usage 是 camelCase（已由黑匣子真机验证过），
        // 写成 snake_case 会让 normalizeUsage 判为"不完整"，金额永远算不出来。
        usage: { inputTokens: input, cacheReadTokens: cacheRead, cacheWriteTokens: 0, outputTokens: output },
      },
    },
  }
}

test('usage 抽取：四档齐全时算出金额与节省', () => {
  const spend = spendOf(modelEvent({}), rates)
  assert.ok(spend)
  // 1000×1e-6 + 4000×0.02e-6 + 200×2e-6
  assert.equal(spend.amount, 0.00148)
  assert.equal(spend.model, 'deepseek-v4-flash')
  assert.equal(spend.saved.toFixed(6), '0.003920')
})

test('usage 缺失或脏值：不产生金额（宁可少记，不记估计值）', () => {
  // 完全没有 usage：没有计费依据
  const none = modelEvent({})
  none.data.message.usage = undefined
  assert.equal(spendOf(none, rates), null)

  // usage 里一个数字都没有
  const empty = modelEvent({})
  empty.data.message.usage = {}
  assert.equal(spendOf(empty, rates), null)

  // 脏值（字符串）同样视为不可信，不猜 0
  const dirty = modelEvent({})
  dirty.data.message.usage = { inputTokens: '1000', outputTokens: 200 }
  assert.equal(spendOf(dirty, rates), null)
})

test('只有部分字段也算完整：缺的按 0 计（宿主偶尔不回 cache 字段）', () => {
  const event = modelEvent({})
  event.data.message.usage = { inputTokens: 1000, outputTokens: 200 }
  const spend = spendOf(event, rates)
  assert.ok(spend)
  assert.equal(spend.amount, 0.0014) // 1000×1e-6 + 200×2e-6
})

test('未知模型：金额为 null 且带原因', () => {
  const spend = spendOf(modelEvent({ model: 'some-unknown-model-9' }), rates)
  assert.ok(spend)
  assert.equal(spend.amount, null)
  assert.equal(spend.reason, 'no-rate')
})

test('非模型事件：不参与计费', () => {
  assert.equal(spendOf({ type: 'tool/call', data: {} }, rates), null)
  assert.equal(spendOf({ type: 'user/message', data: {} }, rates), null)
})

test('落盘文件里没有对话文本、没有绝对路径', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-privacy-'))
  const book = createBook({ statePath: join(dir, 'state.json'), now: () => 1000, flushMs: 0 })
  book.add('session-abc', { amount: 1.5, turn: 1, step: 1 })
  book.annotate('session-abc', { cwdName: 'dsh-plugin-tower', title: '修一下右栏面板' })
  book.close()

  const text = readFileSync(join(dir, 'state.json'), 'utf8')
  assert.ok(text.includes('session-abc'))
  assert.ok(text.includes('dsh-plugin-tower'))
  // 目录名留下，绝对路径必须已经被 baseName 掉（这里直接断言常见泄漏形态）
  assert.ok(!text.includes('/home/user/'))
  assert.ok(!text.includes('prompt'))
  assert.ok(!text.includes('completion'))
})
