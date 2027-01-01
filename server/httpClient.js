import http from 'node:http'
import https from 'node:https'

/**
 * 轻量级 keep-alive HTTP 客户端，面向百万级设备高频上报：
 * - 每个 origin（协议 + 主机 + 端口）复用一个 Agent，连接池复用，避免每请求三次握手
 * - 每请求独立超时 + 支持 AbortSignal，超时/取消统一抛出可识别的错误
 * - 返回值与 fetch 子集兼容：{ ok, status, text: async() => string }，
 *   批量引擎 sendOne 无需分支即可替换 globalThis.fetch
 *
 * 不依赖 undici（项目未安装、node 内置版本不可靠），纯 node:http / node:https 实现。
 */

const DEFAULT_MAX_SOCKETS = 64
const DEFAULT_KEEP_ALIVE_MSECS = 30000

export function createHttpClient({
  maxSockets = DEFAULT_MAX_SOCKETS,
  keepAliveMsecs = DEFAULT_KEEP_ALIVE_MSECS,
} = {}) {
  const agents = new Map()

  function agentFor(parsed) {
    const key = `${parsed.protocol}//${parsed.host}`
    let agent = agents.get(key)
    if (!agent) {
      const factory = parsed.protocol === 'https:' ? https : http
      agent = new factory.Agent({
        keepAlive: true,
        keepAliveMsecs,
        maxSockets,
        scheduling: 'fifo',
      })
      agents.set(key, agent)
    }
    return agent
  }

  function makeAbortError() {
    const error = new Error('请求已取消')
    error.name = 'AbortError'
    return error
  }

  function request(url, { method = 'GET', headers = {}, body, signal, timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      let parsed
      try {
        parsed = new URL(url)
      } catch (error) {
        reject(error)
        return
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        reject(new Error(`仅支持 http 或 https 请求：${url}`))
        return
      }
      if (signal?.aborted) {
        reject(makeAbortError())
        return
      }

      const isHttps = parsed.protocol === 'https:'
      const lib = isHttps ? https : http
      const agent = agentFor(parsed)

      const normalizedHeaders = { ...headers }
      let bodyBuffer = null
      if (body !== undefined && body !== null) {
        bodyBuffer = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body)
        if (normalizedHeaders['Content-Length'] === undefined && normalizedHeaders['content-length'] === undefined) {
          normalizedHeaders['Content-Length'] = bodyBuffer.length
        }
      }

      const req = lib.request({
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: normalizedHeaders,
        agent,
      })

      let settled = false
      const cleanup = () => {
        signal?.removeEventListener?.('abort', onAbort)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        const error = makeAbortError()
        req.destroy(error)
        reject(error)
      }
      signal?.addEventListener?.('abort', onAbort, { once: true })

      if (timeoutMs && timeoutMs > 0) {
        req.setTimeout(timeoutMs, () => {
          if (settled) return
          settled = true
          cleanup()
          const error = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`)
          error.code = 'ETIMEDOUT'
          req.destroy(error)
          reject(error)
        })
      }

      const chunks = []
      req.on('response', (res) => {
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
        res.on('end', () => {
          if (settled) return
          settled = true
          cleanup()
          const status = res.statusCode || 0
          const text = Buffer.concat(chunks).toString('utf8')
          resolve({
            ok: status >= 200 && status < 300,
            status,
            text: async () => text,
          })
        })
        res.on('error', (error) => {
          if (settled) return
          settled = true
          cleanup()
          reject(error)
        })
      })
      req.on('error', (error) => {
        if (settled) return
        settled = true
        cleanup()
        reject(error)
      })

      if (bodyBuffer) req.write(bodyBuffer)
      req.end()
    })
  }

  function close() {
    for (const agent of agents.values()) {
      try {
        agent.destroy()
      } catch {
        /* 忽略关闭异常 */
      }
    }
    agents.clear()
  }

  return { request, close, agentCount: () => agents.size }
}

export function createDefaultHttpClient() {
  return createHttpClient({ maxSockets: DEFAULT_MAX_SOCKETS, keepAliveMsecs: DEFAULT_KEEP_ALIVE_MSECS })
}
