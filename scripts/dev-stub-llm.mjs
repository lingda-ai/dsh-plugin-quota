#!/usr/bin/env node
/**
 * 本地假模型端点（Messages 兼容 SSE），只给"界面联调"用。
 *
 * 用途：没有真实 API Key 时，让 DSH 真的发一次请求并拿到固定 usage，
 * 于是面板里能看到真实的金额与步数——而不是一片空。
 *
 *   node scripts/dev-stub-llm.mjs [port]        # 默认 8791
 *   DEEPSEEK_BASE_URL=http://127.0.0.1:8791 DEEPSEEK_API_KEY=stub dsh --profile <name> --no-open
 *
 * 它不模拟工具调用：只会回一段文本 + 固定 usage。要测工具链路请用带真实 key 的会话。
 */
import { createServer } from 'node:http'

const port = Number(process.argv[2] || 8791)
const USAGE = { input: 1200, cacheRead: 4800, output: 240 }
let calls = 0

const server = createServer((req, res) => {
  let body = ''
  req.on('data', (chunk) => { body += chunk })
  req.on('end', () => {
    calls += 1
    let model = 'deepseek-v4-flash'
    try {
      const parsed = JSON.parse(body)
      if (typeof parsed.model === 'string') model = parsed.model
    } catch {}

    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
    const send = (type, payload) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)

    send('message_start', {
      message: {
        id: `msg_stub_${calls}`,
        type: 'message',
        role: 'assistant',
        model,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: USAGE.input,
          cache_read_input_tokens: USAGE.cacheRead,
          cache_creation_input_tokens: 0,
        },
      },
    })
    send('content_block_start', { index: 0, content_block: { type: 'text', text: '' } })
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: `stub #${calls}：界面联调用的固定回复。` } })
    send('content_block_stop', { index: 0 })
    send('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: USAGE.output } })
    send('message_stop', {})
    res.end()
  })
})

server.listen(port, '127.0.0.1', () => {
  console.log(`stub llm on http://127.0.0.1:${port} (usage in=${USAGE.input} cache=${USAGE.cacheRead} out=${USAGE.output})`)
})
