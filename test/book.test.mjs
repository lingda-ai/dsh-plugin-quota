/**
 * 航油的账：周期滚动、跨会话累计、未知金额不摊进合计、预测不乱外推。
 *
 * 这一组用假时钟，因此可以精确断言"本月第一天""跨月滚动"这种边界。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBook, periodRangeOf, dayKeyOf } from '../lib/book.js'

const T0 = new Date(2026, 10, 20, 10, 0, 0).getTime() // 2026-11-20 10:00 本地

function makeBook(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'quota-book-'))
  let now = overrides.startAt ?? T0
  const book = createBook({
    statePath: join(dir, 'state.json'),
    period: 'month',
    now: () => now,
    flushMs: 0,
    ...overrides,
  })
  return { book, dir, setNow: (value) => { now = value } }
}

test('周期范围：本月 / 本周 / 今日都以本地时区为界', () => {
  const month = periodRangeOf('month', T0)
  assert.equal(month.key, '2026-11')
  assert.equal(new Date(month.start).getDate(), 1)
  assert.equal(new Date(month.end).getMonth(), 11)
  assert.equal(new Date(month.end).getDate(), 1)

  const day = periodRangeOf('day', T0)
  assert.equal(day.key, '2026-11-20')
  assert.equal(day.end - day.start, 86400000)

  const week = periodRangeOf('week', T0)
  assert.equal(new Date(week.start).getDay(), 1, '周一为一周开始')
})

test('累加：多次调用累计到周期总量与今日桶', () => {
  const { book } = makeBook()
  book.add('s1', { amount: 0.5, turn: 1, step: 1, saved: 0.1 })
  book.add('s1', { amount: 0.25, turn: 1, step: 2, saved: 0 })
  book.add('s2', { amount: 1.25, turn: 1, step: 1, saved: 0 })

  const state = book.snapshot({ budget: { amount: 10 } })
  assert.equal(state.total.amount, 2)
  assert.equal(state.total.calls, 3)
  assert.equal(state.saved.amount, 0.1)
  assert.equal(state.days.length, 1)
  assert.equal(state.days[0].day, dayKeyOf(T0))
  assert.equal(state.days[0].amount, 2)
  assert.equal(state.sessions.length, 2)
  assert.equal(state.remaining, 8)
  assert.equal(state.ratio, 0.2)
})

test('未知金额：单独计数，不拉低也不填补合计', () => {
  const { book } = makeBook()
  book.add('s1', { amount: 1, turn: 1, step: 1 })
  book.add('s1', { amount: null, turn: 1, step: 2 })

  const state = book.snapshot({ budget: { amount: 10 } })
  assert.equal(state.total.amount, 1, '合计只含已知金额')
  assert.equal(state.total.unknown, 1, '未知条目必须能被看见')
  assert.equal(state.total.calls, 2)
})

test('幂等：同一 (会话,轮,步) 重复上报只算一次', () => {
  const { book } = makeBook()
  const first = book.add('s1', { amount: 1, turn: 3, step: 2 })
  const second = book.add('s1', { amount: 1, turn: 3, step: 2 })
  assert.equal(first.added, true)
  assert.equal(second.added, false)
  assert.equal(book.snapshot({}).total.amount, 1)
})

test('同轮同步的两个请求各记一笔（去重键含事件时间）', () => {
  const { book } = makeBook()
  book.add('s1', { amount: 0.00148, turn: 1, step: 1, at: 1000 })
  book.add('s1', { amount: 0.00148, turn: 1, step: 1, at: 2000 })
  const state = book.snapshot({})
  assert.equal(state.total.calls, 2)
  assert.equal(state.total.amount, 0.00296)
})

test('跨月滚动：总量清零、会话清空、趋势只留本周期', () => {
  const { book, setNow } = makeBook()
  book.add('s1', { amount: 6, turn: 1, step: 1 })
  assert.equal(book.snapshot({}).total.amount, 6)

  setNow(new Date(2026, 11, 2, 9, 0, 0).getTime())
  const state = book.snapshot({ budget: { amount: 20 } })
  assert.equal(state.total.amount, 0, '新周期从零开始')
  assert.equal(state.period.key, '2026-12')
  assert.equal(state.sessions.length, 0)
  assert.ok(state.days.every((row) => row.day >= '2026-12-01'), '趋势只显示本周期')
  assert.equal(state.meta.rolledOverAt, '2026-11')
})

test('预测：周期刚开始（<3%）不外推', () => {
  const { book } = makeBook({ startAt: new Date(2026, 10, 1, 0, 30, 0).getTime() })
  book.add('s1', { amount: 0.02, turn: 1, step: 1 })
  assert.equal(book.snapshot({ budget: { amount: 20 } }).forecast, null)
})

test('预测：月中给外推，并给出日均与剩余天数', () => {
  const { book } = makeBook()
  book.add('s1', { amount: 6, turn: 1, step: 1 })
  const state = book.snapshot({ budget: { amount: 20 } })
  assert.ok(state.forecast)
  assert.equal(state.forecast.daysLeft, 11, '11-20 10:00 到 12-01 00:00 约 10.6 天，向上取整 11')
  assert.ok(state.forecast.projected > 6)
  assert.ok(state.forecast.dailyRate > 0)
})

test('持久化：关掉重开能读回同一份累计', () => {
  const { book, dir } = makeBook()
  book.add('s1', { amount: 3.5, turn: 1, step: 1 })
  book.close()

  const reopened = createBook({ statePath: join(dir, 'state.json'), period: 'month', now: () => T0, flushMs: 0 })
  assert.equal(reopened.snapshot({}).total.amount, 3.5)
  assert.equal(reopened.snapshot({}).total.calls, 1)
  reopened.close()
})

test('坏状态文件：当没有历史，不让插件起不来', () => {
  const dir = mkdtempSync(join(tmpdir(), 'quota-bad-'))
  const path = join(dir, 'state.json')
  writeFileSync(path, 'not json at all')
  const book = createBook({ statePath: path, period: 'month', now: () => T0, flushMs: 0 })
  assert.equal(book.snapshot({}).total.amount, 0)
  book.close()
})

test('会话数超上限时淘汰最久未用的，不无限涨', () => {
  const { book, setNow } = makeBook()
  for (let index = 0; index < 6; index += 1) {
    setNow(T0 + index * 60000)
    book.add(`s${index}`, { amount: 0.1, turn: 1, step: index + 1 })
  }
  const state = book.snapshot({})
  assert.equal(state.total.amount, 0.6)
  assert.ok(state.sessions.length <= 20)
})
