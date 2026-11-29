#!/usr/bin/env node
/**
 * 航油真机验证：在**没有真实模型凭据**的机器上，验证"记钱 + 到线降级"整条链路。
 *
 * 做法：
 *   1. 本地起 Messages 兼容端点，固定 usage，并**记录每次请求用的模型名**；
 *   2. 写一个极小的预算（amount=0.0001）+ 降级到 "quota-downgrade-probe"，让第一轮就超线；
 *   3. 起 DSH（acp profile）发两轮 prompt：
 *        - 第 1 轮：正常模型
 *        - 第 2 轮：**应当**被降级到 probe 模型
 *   4. 断言：状态文件里金额与手算一致；stub 第二次收到的 model 就是 probe 模型。
 *
 * 诚实边界：模型是假的、token 是固定值；它证明的是"采集 → 计价 → 累计 → 判定 → 换路由"，
 * 不证明模型质量。
 *
 *   node scripts/verify-real-host.mjs [--profile quota-check] [--cwd /home/user/lingzhi]
 */
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { homedir } from 'node:os'

const argOf = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const profile = argOf('profile', 'quota-check')
const workDir = resolve(argOf('cwd', '/home/user/lingzhi'))
const dshBin = join(workDir, 'node_modules/.bin/dsh')

const USAGE = { input: 1000, cacheRead: 4000, output: 200 }
const EXPECTED = USAGE.input * 1e-6 + USAGE.cacheRead * 0.02e-6 + USAGE.output * 2e-6
const PROBE_MODEL = 'quota-downgrade-probe'
const PROMPT_TEXT = 'quota-verify-token-绝不落盘'

const stateDir = join(process.env.DSH_HOME ?? homedir(), '.dsh', 'ops', 'quota')
const statePath = join(stateDir, 'state.json')
const policyPath = join(stateDir, 'policy.json')

if (!existsSync(dshBin)) {
  console.error(`✗ 找不到 ${dshBin}（--cwd 指向含 DSH 的目录）`)
  process.exit(1)
}

mkdirSync(stateDir, { recursive: true })
for (const name of readdirSync(stateDir)) {
  if (name === 'state.json' || name === 'state.json.tmp') writeFileSync(join(stateDir, name), '')
}
writeFileSync(policyPath, JSON.stringify({
  budget: { period: 'month', amount: 0.0001 },
  thresholds: { warn: 0.8, limit: 1 },
  action: { atWarn: 'notify', atLimit: 'downgrade', downgradeModel: PROBE_MODEL },
}, null, 2))

const seenModels = []
const seenTools = []
let seq = 0
const stub = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    seq += 1
    let requestedModel = 'unknown'
    try {
      const parsed = JSON.parse(body)
      if (typeof parsed.model === 'string') requestedModel = parsed.model
    } catch {}
    seenModels.push(requestedModel)
    try {
      const parsed = JSON.parse(body)
      const tools = Array.isArray(parsed.tools) ? parsed.tools.map((tool) => tool.name) : []
      if (tools.length > 0) seenTools.push(tools)
    } catch {}

    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
    send('message_start', {
      message: {
        id: `msg_quota_${seq}`,
        type: 'message',
        role: 'assistant',
        model: requestedModel,
        content: [],
        stop_reason: null,
        // 这里是**上游 provider 的线上协议**（Anthropic 风格 snake_case），
        // 不是 DSH 事件里的 camelCase——两层名字不同，混用会让宿主读到全 0。
        usage: {
          input_tokens: USAGE.input,
          cache_read_input_tokens: USAGE.cacheRead,
          cache_creation_input_tokens: 0,
        },
      },
    })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'quota-ok' } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: USAGE.output } })
    send('message_stop', {})
    res.end()
  })
})

await new Promise((done) => stub.listen(0, '127.0.0.1', done))
const port = stub.address().port
console.log(`· 本地端点 127.0.0.1:${port} · 预算 0.0001 · 降级模型 ${PROBE_MODEL}`)

const child = spawn(dshBin, ['--profile', profile], {
  cwd: workDir,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: { ...process.env, DEEPSEEK_BASE_URL: `http://127.0.0.1:${port}`, DEEPSEEK_API_KEY: 'verify-local' },
})
let stderr = ''
child.stderr.on('data', (chunk) => { stderr += chunk.toString() })

const sdkDir = readdirSync(join(workDir, 'node_modules/.pnpm')).find((name) => name.startsWith('@agentclientprotocol+sdk@'))
const sdkPath = join(workDir, 'node_modules/.pnpm', sdkDir, 'node_modules/@agentclientprotocol/sdk/dist/acp.js')
const { ClientSideConnection, ndJsonStream, PROTOCOL_VERSION } = await import(sdkPath)
const { Writable, Readable } = await import('node:stream')

const conn = new ClientSideConnection(
  () => ({ sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }) }),
  ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
)
await conn.initialize({ protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} })
const session = await conn.newSession({ cwd: workDir, mcpServers: [] })
await new Promise((done) => setTimeout(done, 300))

await conn.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: PROMPT_TEXT }] })
await new Promise((done) => setTimeout(done, 1200))
await conn.prompt({ sessionId: session.sessionId, prompt: [{ type: 'text', text: PROMPT_TEXT }] })
await new Promise((done) => setTimeout(done, 2000))

const checks = []
const check = (name, pass, detail = '') => checks.push({ name, pass: Boolean(pass), detail })

check('插件加载无告警', !/lingda-quota.*(error|失败)/i.test(stderr), '')
check('状态文件已落盘', existsSync(statePath), statePath)

let state = null
try {
  state = JSON.parse(readFileSync(statePath, 'utf8'))
} catch (error) {
  check('状态文件可解析', false, String(error.message))
}
if (state && state.total) {
  check('状态文件可解析', true, '')
  const amount = state.total.amount
  // 第一轮用的是正常模型（价表里有），第二轮被降级到探测模型（价表里没有）。
  // 所以：已知金额 = 一轮的钱；未知条目 = 1。这不是 bug，是"未知即未知"的正确表现。
  check('已知金额与手算一致（一 轮）', Number.isFinite(amount) && Math.abs(amount - EXPECTED) < 2e-6,
    `${amount} ≈ ${EXPECTED.toFixed(6)}`)
  check('降级那轮计入"费率未知"而不是 0', state.total.unknown === 1, String(state.total.unknown))
  check('调用次数为 2', state.total.calls === 2, String(state.total.calls))
  check('计入今日桶', Object.keys(state.buckets ?? {}).length >= 1, String(Object.keys(state.buckets ?? {}).length))
  check('会话被记到', Object.keys(state.sessions ?? {}).length >= 1, String(Object.keys(state.sessions ?? {}).length))
  check('prompt 文本未落盘', !JSON.stringify(state).includes('quota-verify-token'), '')
  check('无绝对路径泄漏', !JSON.stringify(state).includes(workDir), '')
}

check('模型侧可见 quota_query 工具', (seenTools[0] ?? []).includes('quota_query'), (seenTools[0] ?? []).join(',').slice(0, 200))
check('stub 收到两次请求', seenModels.length === 2, JSON.stringify(seenModels))
check('第二轮被降级到 probe 模型', seenModels[1] === PROBE_MODEL, `实际 ${seenModels[1]}`)

child.kill()
stub.close()

console.log('')
for (const item of checks) console.log(`${item.pass ? '✓' : '✗'} ${item.name}  ${item.detail}`)
const failed = checks.filter((item) => !item.pass).length
if (failed > 0) console.error('\n--- DSH stderr（尾部）---\n' + stderr.slice(-1200))
console.log(failed === 0 ? '\n全部通过（模型为本地固定端点）' : `\n${failed} 项未通过`)
process.exit(failed === 0 ? 0 : 1)
