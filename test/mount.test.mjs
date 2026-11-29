/**
 * 装配回归：cordis 的服务必须声明依赖才能取。
 *
 * 0.1.2 的真机故障长这样：`ctx.tools` 在没 inject 的情况下直接读会抛
 * "cannot get property tools without inject"，外面套了 try 就变成静默失败——
 * 插件正常加载、面板正常、记账正常，只有 `quota_query` 工具**不存在**，
 * 而没有任何日志提醒你。
 *
 * 这个测试用一个"读 ctx.tools 就抛"的假 ctx 把这条契约钉住。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function fakeCtx({ withTools = true, withWeb = true } = {}) {
  const registered = []
  const injected = []
  const webRoutes = []
  const tools = { register: (tool) => registered.push(tool) }
  const webServer = { register: (route) => webRoutes.push(route) }

  const services = {}
  if (withTools) services.tools = tools
  if (withWeb) services.webServer = webServer

  const ctx = {
    inject(services_, callback) {
      injected.push(...services_)
      // 宿主行为：只有声明过的服务在回调里可见
      const inner = {}
      for (const key of services_) {
        if (!services[key]) throw new Error(`missing service ${key}`)
        inner[key] = services[key]
      }
      inner.get = (name) => inner[name] ?? null
      inner.effect = (fn) => fn()
      callback(inner)
    },
    effect: (fn) => fn(),
    on: () => () => {},
    provide: () => {},
    get: () => null,
  }
  // 模拟 cordis：未 inject 直接读服务属性会抛
  for (const key of ['tools', 'webServer']) {
    Object.defineProperty(ctx, key, {
      get() {
        throw new Error(`cannot get property "${key}" without inject`)
      },
    })
  }
  return { ctx, registered, injected, webRoutes }
}

const home = mkdtempSync(join(tmpdir(), 'quota-mount-'))

test('通过 ctx.inject(["tools"]) 注册 quota_query，而不是直接读 ctx.tools', async () => {
  const { apply } = await import('../index.js')
  const { ctx, registered, injected } = fakeCtx()
  assert.doesNotThrow(() => apply(ctx, { home, stateDir: join(home, 'state'), policyPath: join(home, 'policy.json') }))
  assert.ok(injected.includes('tools'), '必须声明 tools 依赖')
  assert.equal(registered.length, 1)
  assert.equal(registered[0].name, 'quota_query')
  assert.equal(typeof registered[0].execute, 'function')
})

test('没有 tools 服务时不抛（tui / 精简 profile）', async () => {
  const { apply } = await import('../index.js')
  const { ctx } = fakeCtx({ withTools: false, withWeb: false })
  const patched = { ...ctx, inject: (services, cb) => { assert.ok(services.length > 0); void cb } }
  assert.doesNotThrow(() => apply(patched, { home, stateDir: join(home, 'state2'), policyPath: join(home, 'policy.json') }))
})

test('工具返回值是给人读的句子，而不是 JSON', async () => {
  const { apply } = await import('../index.js')
  const { ctx, registered } = fakeCtx()
  apply(ctx, { home, stateDir: join(home, 'state3'), policyPath: join(home, 'policy.json') })
  const tool = registered[0]
  const text = await tool.execute({})
  assert.equal(typeof text, 'string')
  assert.match(text, /预算|额度/)
  assert.ok(!/^\{/.test(text.trim()), '不要直接吐 JSON')
})

test.after(() => rmSync(home, { recursive: true, force: true }))
