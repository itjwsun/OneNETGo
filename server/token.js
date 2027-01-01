import { createHmac } from 'node:crypto'
import { buildResource, buildStringForSignature } from '../src/api/token.js'
import { METHOD_OPTIONS, TOKEN_VERSION } from '../src/config.js'

const VALID_METHODS = new Set(METHOD_OPTIONS.map((item) => item.value))

function base64KeyBytes(productKey) {
  const normalized = String(productKey ?? '').replace(/\s+/g, '')
  if (!normalized) throw new Error('缺少产品 Key')
  const bytes = Buffer.from(normalized, 'base64')
  if (!bytes.length) throw new Error('产品 Key 不是有效的 Base64 字符串')
  return bytes
}

/**
 * 服务端生成 OneNET 设备 Token，格式与浏览器端 src/api/token.js 完全一致。
 * 批量上报时每台设备都要独立签名，因此这里使用 node:crypto 同步计算，避免异步开销。
 */
export function createDeviceToken({
  productId,
  deviceName,
  productKey,
  method = 'sha1',
  ttlSeconds = 3600,
  nowSeconds,
}) {
  const pid = String(productId ?? '').trim()
  const device = String(deviceName ?? '').trim()
  if (!pid) throw new Error('缺少产品 ID')
  if (!device) throw new Error('缺少设备名称')

  const algorithm = String(method ?? 'sha1').toLowerCase()
  if (!VALID_METHODS.has(algorithm)) throw new Error(`不支持的签名算法：${method}`)

  const ttl = Number(ttlSeconds)
  if (!Number.isInteger(ttl) || ttl <= 0) throw new Error('Token 有效期必须是正整数（秒）')

  const now = nowSeconds === undefined ? Date.now() / 1000 : Number(nowSeconds)
  if (!Number.isFinite(now)) throw new Error('无法获取当前时间，不能生成 Token')

  const et = Math.floor(now) + ttl
  const res = buildResource(pid, device)
  const stringForSignature = buildStringForSignature({ et, method: algorithm, res, version: TOKEN_VERSION })
  const sign = createHmac(algorithm, base64KeyBytes(productKey))
    .update(stringForSignature, 'utf8')
    .digest('base64')

  const token = [
    `version=${encodeURIComponent(TOKEN_VERSION)}`,
    `res=${encodeURIComponent(res)}`,
    `et=${encodeURIComponent(String(et))}`,
    `method=${encodeURIComponent(algorithm)}`,
    `sign=${encodeURIComponent(sign)}`,
  ].join('&')

  return { token, et, res, method: algorithm, sign, version: TOKEN_VERSION }
}