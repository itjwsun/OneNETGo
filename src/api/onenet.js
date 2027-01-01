import { PROTOCOL, PROXY_PREFIX, PROXY_TARGET_HEADER, THING_MODEL_VERSION } from '../config.js'
import { generateToken } from './token.js'

export const REPORT_KINDS = {
  property: {
    label: '设备属性上报',
    path: '/device/thing/property/post',
    topicAction: 'thing/property/post',
  },
  event: {
    label: '设备事件上报',
    path: '/device/thing/event/post',
    topicAction: 'thing/event/post',
  },
}

export const ERROR_CODE_LABELS = {
  succ: '成功',
  internalServerError: '内部错误',
  authPermissionDeny: '鉴权失败',
  parameterRequired: '缺少请求参数',
  invalidParameter: '不合法的请求参数',
  setPropertyFailed: '设备属性设置失败',
  callTmServiceFailed: '物模型服务调用失败',
  subDeviceLoginFailed: '子设备登录失败',
  subDeviceLogoutFailed: '子设备登出失败',
  addTopoFailed: '添加子设备失败',
  deleteTopoFailed: '删除子设备失败',
  getTopoFailed: '查询拓扑关系失败',
  reachRateLimit: '达到请求限制',
}

export function normalizeBaseUrl(baseUrl) {
  return String(baseUrl ?? '')
    .trim()
    .replace(/\/+$/, '')
}

export function validateBaseUrl(baseUrl) {
  const value = normalizeBaseUrl(baseUrl)
  if (!value) throw new Error('请填写平台接口地址')

  if (/^https?:\/\//i.test(value)) {
    let url
    try {
      url = new URL(value)
    } catch {
      throw new Error('平台接口地址格式不正确')
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('平台接口地址仅支持 http 或 https')
    }
    if (!url.hostname) throw new Error('平台接口地址格式不正确')
    if (url.username || url.password) throw new Error('平台接口地址不能包含用户名或密码')
    if (url.search || url.hash) throw new Error('平台接口地址不能包含查询参数或锚点')
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  }

  if (!value.startsWith('/') || value.startsWith('//')) {
    throw new Error('平台接口地址需以 http://、https:// 或 / 开头')
  }
  return value
}

export function shouldUseProxy(baseUrl, { viaProxy = true, pageOrigin } = {}) {
  if (!viaProxy) return false
  const value = normalizeBaseUrl(baseUrl)
  if (!/^https?:\/\//i.test(value)) return false
  if (!pageOrigin) return true
  try {
    return new URL(value).origin !== new URL(pageOrigin).origin
  } catch {
    return true
  }
}

export function getReportPath(kind) {
  const config = REPORT_KINDS[kind]
  if (!config) throw new Error(`不支持的请求类型：${kind}`)
  return config.path
}

export function buildTopic(productId, deviceName, kind) {
  const config = REPORT_KINDS[kind]
  if (!config) throw new Error(`不支持的请求类型：${kind}`)

  const pid = String(productId ?? '').trim()
  const device = String(deviceName ?? '').trim()
  if (!pid) throw new Error('请先填写产品 ID')
  if (!device) throw new Error('请先填写设备名称')

  return `$sys/${pid}/${device}/${config.topicAction}`
}

function buildReportPathAndQuery(productId, deviceName, kind, protocol) {
  const topic = buildTopic(productId, deviceName, kind)
  const path = getReportPath(kind)
  return {
    topic,
    pathAndQuery: `${path}?topic=${encodeURIComponent(topic)}&protocol=${encodeURIComponent(protocol)}`,
  }
}

export function buildReportUrl({
  baseUrl,
  productId,
  deviceName,
  kind,
  protocol = PROTOCOL,
}) {
  const base = validateBaseUrl(baseUrl)
  const { pathAndQuery } = buildReportPathAndQuery(productId, deviceName, kind, protocol)
  return `${base}${pathAndQuery}`
}

export function createMessageId(now = Date.now()) {
  return String(now).replace(/\D/g, '').slice(-13)
}

export function getErrorLabel(rawError) {
  if (!rawError) return ''
  const code = String(rawError).split(':')[0].trim()
  return ERROR_CODE_LABELS[code] || '平台返回错误'
}

export function getErrorHint(rawError) {
  const raw = String(rawError ?? '')
  if (raw.includes('1108')) {
    return 'Token 签名未通过：请核对产品 ID、设备名称和产品 Key 是否属于当前环境，且未被重置。'
  }
  if (raw.includes('1104')) {
    return 'Token 已过期，请检查本机时间或重新生成 Token 后再试。'
  }
  if (raw.includes('1102')) {
    return 'Token 格式不正确，请重新生成后再试。'
  }
  if (raw.includes('1103')) {
    return '资源路径格式不正确，请检查产品 ID 与设备名称。'
  }
  if (raw.includes('1110')) {
    return '平台不支持当前签名算法，请改用 HMAC-SHA1 或 HMAC-SHA256。'
  }
  if (/parameterRequired/i.test(raw)) {
    return '请检查 topic、protocol 以及请求体中的 id、version、params 是否齐全。'
  }
  if (/invalidParameter/i.test(raw)) {
    return '请检查 topic 格式、设备名称，以及物模型标识符、数据类型和取值范围是否合法。'
  }
  if (raw.includes('无法访问目标平台')) {
    return '无法连接目标平台：请检查接口地址、端口及网络连通性，并确认 HTTPS 证书有效。'
  }
  if (raw.includes('目标平台响应超时')) {
    return '目标平台响应超时，请检查平台地址与网络连通性后重试。'
  }
  return ''
}

function measureNow() {
  return globalThis.performance?.now ? globalThis.performance.now() : Date.now()
}

const TOKEN_CACHE_LIMIT = 5000
const TOKEN_EXPIRY_MARGIN_SECONDS = 60
const tokenCache = new Map()

function readCachedToken(key, nowSeconds) {
  const entry = tokenCache.get(key)
  if (!entry) return null
  if (entry.info.et - TOKEN_EXPIRY_MARGIN_SECONDS <= nowSeconds) {
    tokenCache.delete(key)
    return null
  }
  return entry.info
}

function writeCachedToken(key, info) {
  if (tokenCache.size >= TOKEN_CACHE_LIMIT) {
    const oldestKey = tokenCache.keys().next().value
    tokenCache.delete(oldestKey)
  }
  tokenCache.set(key, { info })
}

export function clearTokenCache() {
  tokenCache.clear()
}

export async function sendThingReport({
  baseUrl,
  productId,
  deviceName,
  productKey,
  method = 'sha1',
  ttlSeconds = 3600,
  kind,
  payload,
  protocol = PROTOCOL,
  proxy = false,
  timeoutMs = 15000,
  fetchImpl,
  nowSeconds,
}) {
  if (!REPORT_KINDS[kind]) throw new Error(`不支持的请求类型：${kind}`)
  if (!payload || typeof payload !== 'object') throw new Error('请求体不能为空')

  const fetcher = fetchImpl || globalThis.fetch
  if (typeof fetcher !== 'function') throw new Error('当前运行环境不支持 fetch')

  const tokenNowSeconds = nowSeconds === undefined ? Date.now() / 1000 : Number(nowSeconds)
  const tokenCacheKey = `${productId}|${deviceName}|${method}|${ttlSeconds}`
  let tokenInfo = readCachedToken(tokenCacheKey, tokenNowSeconds)
  if (!tokenInfo) {
    tokenInfo = await generateToken({
      productId,
      deviceName,
      productKey,
      method,
      ttlSeconds,
      nowSeconds,
    })
    if (tokenNowSeconds + TOKEN_EXPIRY_MARGIN_SECONDS < tokenInfo.et) {
      writeCachedToken(tokenCacheKey, tokenInfo)
    }
  }
  const base = validateBaseUrl(baseUrl)
  const { topic, pathAndQuery } = buildReportPathAndQuery(productId, deviceName, kind, protocol)
  const logicalUrl = `${base}${pathAndQuery}`
  const requestUrl = proxy ? `${PROXY_PREFIX}${pathAndQuery}` : logicalUrl
  const headers = {
    'Content-Type': 'application/json',
    token: tokenInfo.token,
  }
  if (proxy) headers[PROXY_TARGET_HEADER] = encodeURIComponent(base)
  const bodyText = JSON.stringify(payload)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const startedAt = measureNow()
  let httpStatus = null
  let rawText = ''
  let data = null
  let failure = null

  try {
    const response = await fetcher(requestUrl, {
      method: 'POST',
      headers,
      body: bodyText,
      signal: controller.signal,
    })
    httpStatus = response.status
    rawText = await response.text()

    try {
      data = rawText ? JSON.parse(rawText) : null
    } catch {
      data = null
    }

    const isRecord = data !== null && typeof data === 'object' && !Array.isArray(data)
    if (!response.ok) {
      const serverError = isRecord && data.error !== undefined ? String(data.error) : ''
      failure = {
        code: 'HTTP_ERROR',
        message: serverError
          ? `接口返回 HTTP ${response.status}：${serverError}`
          : `接口返回 HTTP ${response.status}`,
      }
    } else if (!isRecord) {
      failure = {
        code: 'INVALID_RESPONSE',
        message: '接口返回的不是合法 JSON 对象',
      }
    } else if (data.errno === undefined) {
      failure = {
        code: 'INVALID_RESPONSE',
        message: '响应中缺少 errno 字段',
      }
    } else if (Number(data.errno) !== 0) {
      failure = {
        code: 'ONENET_ERROR',
        message: data.error ? String(data.error) : `平台返回 errno ${data.errno}`,
      }
    }
  } catch (error) {
    if (error?.name === 'AbortError') {
      failure = {
        code: 'TIMEOUT',
        message: `请求超时（${Math.round(timeoutMs / 1000)} 秒）`,
      }
    } else {
      failure = {
        code: 'NETWORK_ERROR',
        message: error?.message || '网络请求失败',
      }
    }
  } finally {
    clearTimeout(timer)
  }

  const durationMs = Math.max(0, Math.round(measureNow() - startedAt))
  const isRecord = data !== null && typeof data === 'object' && !Array.isArray(data)
  const errno = isRecord && data.errno !== undefined ? data.errno : null
  const rawError = isRecord && data.error !== undefined ? String(data.error) : null
  const ok = !failure && Number(errno) === 0

  return {
    ok,
    kind,
    kindLabel: REPORT_KINDS[kind].label,
    at: new Date(),
    httpStatus,
    errno,
    rawError,
    errorLabel: getErrorLabel(rawError),
    hint: getErrorHint(rawError),
    failure,
    data,
    rawText,
    durationMs,
    request: {
      method: 'POST',
      url: logicalUrl,
      transportUrl: requestUrl,
      proxied: Boolean(proxy),
      headers,
      bodyText,
      topic,
      protocol,
      payload,
      modelVersion: THING_MODEL_VERSION,
    },
    tokenInfo,
  }
}
