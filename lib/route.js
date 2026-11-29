/**
 * 只读 HTTP 面：面板要什么就给什么，一次一个 JSON。
 *
 * 约定（与黑匣子一致，用户已经习惯）：
 *   - 查询键：state / policy / sessions
 *   - 业务失败一律 200 + {ok:false, error}，不用 4xx 让前端猜
 *   - 不提供任何写操作：预算策略是文件，改文件比调接口更可审计
 */
export const API_PREFIX = '/dsh-quota/api'

export function createApi({ book, policyLoader }) {
  return {
    state() {
      const loaded = policyLoader()
      return {
        ok: true,
        policy: loaded.policy,
        policyWarnings: loaded.warnings,
        policyPath: loaded.path,
        policyExists: loaded.exists,
        ...book.snapshot(loaded.policy),
      }
    },
    policy() {
      const loaded = policyLoader()
      return { ok: true, policy: loaded.policy, warnings: loaded.warnings, path: loaded.path, exists: loaded.exists }
    },
    sessions() {
      const snapshot = book.snapshot(policyLoader().policy)
      return { ok: true, sessions: snapshot.sessions, total: snapshot.total, limit: snapshot.limit }
    },
  }
}

export function handleRequest(api, req, res) {
  const send = (status, body) => {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'content-length': Buffer.byteLength(text),
    })
    res.end(text)
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(200, { ok: false, error: '只提供只读查询' })
    return
  }

  let url
  try {
    url = new URL(req.url ?? '/', 'http://localhost')
  } catch {
    send(200, { ok: false, error: '请求地址不合法' })
    return
  }

  const has = (key) => url.searchParams.has(key)
  try {
    if (has('state')) send(200, api.state())
    else if (has('policy')) send(200, api.policy())
    else if (has('sessions')) send(200, api.sessions())
    else send(200, { ok: false, error: '未知查询：用 state / policy / sessions' })
  } catch (error) {
    send(200, { ok: false, error: error instanceof Error ? error.message : String(error) })
  }
}
