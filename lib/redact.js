/**
 * 脱敏与文件名规范化。
 *
 * 黑匣子的隐私底线比流水更硬：**内容零拷贝**。
 *   - 不存 prompt / completion / 工具参数 / 工具返回；
 *   - 错误只留错误码，不留 message（message 里常带路径与代码片段）；
 *   - 绝对路径不入账，只留最后一级目录名；
 *   - 会话标题会落盘（它本来就是用户可见的元数据），但要截断并擦掉密钥。
 *
 * 这些函数是纯函数，便于单测直接断言"脏东西进不去"。
 */
import { createHash } from 'node:crypto'

const SECRET_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
  /\b(api[_-]?key|token|secret|password)\s*[:=]\s*[^\s,;]{6,}/gi,
  /\bnpm_[A-Za-z0-9]{10,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
]

/** 绝对路径（POSIX 与 Windows 两种），整体替换成 [path]。 */
const ABS_PATH = /(?:^|[\s"'(])((?:[A-Za-z]:)?(?:[\\/](?:[^\\/\s"']+)){2,})/g

export function redactText(value, maxLength = 120) {
  if (typeof value !== 'string') return ''
  let text = value
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, '[redacted]')
  text = text.replace(ABS_PATH, ' [path]')
  text = text.replace(/\s+/g, ' ').trim()
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text
}

/** 错误码白名单化：只放行短标识符，其余一律归为 error。 */
export function safeCode(value) {
  if (typeof value !== 'string') return null
  const code = value.trim()
  if (code.length === 0 || code.length > 40) return null
  return /^[A-Za-z0-9_.:-]+$/.test(code) ? code : null
}

/** 目录名（不含绝对路径），用于区分工作区而不泄露路径。 */
export function baseName(path) {
  if (typeof path !== 'string' || path.length === 0) return null
  const parts = path.split(/[\\/]+/).filter(Boolean)
  const last = parts.length > 0 ? parts[parts.length - 1] : null
  return last === null ? null : redactText(last, 48)
}

export function shortHash(value) {
  return createHash('sha1').update(String(value)).digest('hex').slice(0, 6)
}

/** 文件名安全化：只允许 [A-Za-z0-9._-]，其余替换成 _，并限制长度。 */
export function safeFileName(id) {
  const raw = typeof id === 'string' ? id : String(id ?? '')
  return raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown'
}
