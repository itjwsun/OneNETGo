import { PROXY_PREFIX, PROXY_TARGET_HEADER } from '../src/config.js'

function matchesPrefix(url, prefix) {
  if (typeof url !== 'string') return false
  return url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`)
}

export function isProxyPath(url) {
  return matchesPrefix(url, PROXY_PREFIX)
}

export function resolveTargetBase(rawValue) {
  const raw = Array.isArray(rawValue) ? rawValue[0] : rawValue
  const encoded = typeof raw === 'string' ? raw.trim() : ''
  if (!encoded) throw new Error('缺少目标平台地址')

  let decoded
  try {
    decoded = decodeURIComponent(encoded)
  } catch {
    throw new Error('目标平台地址编码无效')
  }

  let url
  try {
    url = new URL(decoded)
  } catch {
    throw new Error('目标平台地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('目标平台仅支持 http/https 地址')
  }
  if (url.username || url.password) throw new Error('目标平台地址不能包含用户名或密码')
  if (url.search || url.hash) throw new Error('目标平台地址不能包含查询参数或锚点')

  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function buildUpstreamUrl(encodedTarget, pathWithQuery) {
  const base = resolveTargetBase(encodedTarget)
  const suffix = String(pathWithQuery || '/').startsWith('/') ? String(pathWithQuery || '/') : `/${pathWithQuery}`
  const target = new URL(`${base}${suffix}`)
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('目标平台仅支持 http/https 地址')
  }
  return target
}

async function readRequestBody(req) {
  const chunks = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
  }
  return Buffer.concat(chunks)
}

function sendJson(res, statusCode, message) {
  if (res.headersSent || res.writableEnded) return
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify({ errno: -1, error: message }))
}

export function createOnenetProxyMiddleware({
  prefix = PROXY_PREFIX,
  headerName = PROXY_TARGET_HEADER,
  timeoutMs = 20000,
} = {}) {
  return async function onenetDynamicProxy(req, res, next) {
    if (!matchesPrefix(req.url, prefix)) return next()

    let upstreamUrl
    try {
      const pathWithQuery = req.url.slice(prefix.length) || '/'
      upstreamUrl = buildUpstreamUrl(req.headers[headerName], pathWithQuery)
    } catch (error) {
      sendJson(res, 400, error?.message || '代理请求参数错误')
      return
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const abortOnClientClose = () => {
      if (!res.writableFinished && !res.writableEnded) controller.abort()
    }
    res.on('close', abortOnClientClose)

    try {
      const headers = {}
      if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
      if (req.headers.token) headers.token = req.headers.token
      if (req.headers.accept) headers.accept = req.headers.accept

      const init = {
        method: req.method || 'GET',
        headers,
        redirect: 'follow',
        signal: controller.signal,
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        init.body = await readRequestBody(req)
      }

      const upstream = await fetch(upstreamUrl, init)
      const payload = Buffer.from(await upstream.arrayBuffer())
      if (res.destroyed || res.headersSent || res.writableEnded) return

      res.statusCode = upstream.status
      const contentType = upstream.headers.get('content-type')
      if (contentType) res.setHeader('Content-Type', contentType)
      res.end(payload)
    } catch (error) {
      if (res.destroyed || res.headersSent || res.writableEnded) return
      const message =
        error?.name === 'AbortError'
          ? '目标平台响应超时'
          : `无法访问目标平台：${error?.cause?.code || error?.cause?.message || error?.message || '网络错误'}`
      sendJson(res, 502, message)
    } finally {
      clearTimeout(timer)
      res.off('close', abortOnClientClose)
    }
  }
}

export function onenetProxyPlugin(options) {
  const middleware = createOnenetProxyMiddleware(options)
  return {
    name: 'onenet-dynamic-proxy',
    configureServer(server) {
      server.middlewares.use(middleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware)
    },
  }
}
