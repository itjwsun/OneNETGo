import { METHOD_OPTIONS, TOKEN_VERSION } from '../config.js'

const HASH_NAMES = {
  sha1: 'SHA-1',
  sha256: 'SHA-256',
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
]

const MD5_K = new Uint32Array(64)
for (let i = 0; i < 64; i += 1) {
  MD5_K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
}

function md5Bytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  const byteLength = bytes.length
  const paddedLength = Math.floor((byteLength + 8) / 64) * 64 + 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[byteLength] = 0x80

  const bitLength = byteLength * 8
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, bitLength >>> 0, true)
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000) >>> 0, true)

  let a0 = 0x67452301
  let b0 = 0xefcdab89
  let c0 = 0x98badcfe
  let d0 = 0x10325476
  const words = new Uint32Array(16)

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      words[i] = view.getUint32(offset + i * 4, true)
    }

    let a = a0
    let b = b0
    let c = c0
    let d = d0

    for (let i = 0; i < 64; i += 1) {
      let f
      let g
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }

      f = (f + a + MD5_K[i] + words[g]) >>> 0
      a = d
      d = c
      c = b
      const shift = MD5_SHIFTS[i]
      b = (b + ((f << shift) | (f >>> (32 - shift)))) >>> 0
    }

    a0 = (a0 + a) >>> 0
    b0 = (b0 + b) >>> 0
    c0 = (c0 + c) >>> 0
    d0 = (d0 + d) >>> 0
  }

  const digest = new Uint8Array(16)
  const digestView = new DataView(digest.buffer)
  digestView.setUint32(0, a0, true)
  digestView.setUint32(4, b0, true)
  digestView.setUint32(8, c0, true)
  digestView.setUint32(12, d0, true)
  return digest
}

function concatBytes(...chunks) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0)
  const result = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    result.set(chunk, offset)
    offset += chunk.length
  }
  return result
}

function hmacMd5(keyBytes, messageBytes) {
  const blockSize = 64
  const normalizedKey = keyBytes.length > blockSize ? md5Bytes(keyBytes) : keyBytes
  const keyBlock = new Uint8Array(blockSize)
  keyBlock.set(normalizedKey)

  const innerPad = new Uint8Array(blockSize)
  const outerPad = new Uint8Array(blockSize)
  for (let i = 0; i < blockSize; i += 1) {
    innerPad[i] = keyBlock[i] ^ 0x36
    outerPad[i] = keyBlock[i] ^ 0x5c
  }

  return md5Bytes(concatBytes(outerPad, md5Bytes(concatBytes(innerPad, messageBytes))))
}

export function base64ToBytes(value) {
  const normalized = String(value ?? '').replace(/\s+/g, '')
  if (!normalized) {
    throw new Error('请输入产品 Key')
  }
  if (normalized.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    throw new Error('产品 Key 不是有效的 Base64 字符串')
  }

  let binary
  try {
    binary = atob(normalized)
  } catch {
    throw new Error('产品 Key 不是有效的 Base64 字符串')
  }

  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export function bytesToBase64(bytes) {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

async function hmacDigest(method, keyBytes, messageBytes) {
  if (method === 'md5') {
    return hmacMd5(keyBytes, messageBytes)
  }

  const hashName = HASH_NAMES[method]
  const subtle = globalThis.crypto?.subtle
  if (!subtle) {
    throw new Error('当前运行环境不支持 Web Crypto，无法计算签名')
  }

  const cryptoKey = await subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: hashName },
    false,
    ['sign'],
  )
  return new Uint8Array(await subtle.sign('HMAC', cryptoKey, messageBytes))
}

export function buildResource(productId, deviceName) {
  return `products/${productId}/devices/${deviceName}`
}

export function buildStringForSignature({ et, method, res, version = TOKEN_VERSION }) {
  return [et, method, res, version].join('\n')
}

export async function generateToken({
  productId,
  deviceName,
  productKey,
  method = 'sha1',
  ttlSeconds = 3600,
  nowSeconds,
}) {
  const pid = String(productId ?? '').trim()
  const device = String(deviceName ?? '').trim()
  if (!pid) throw new Error('请输入产品 ID')
  if (!device) throw new Error('请输入设备名称')
  if (!METHOD_OPTIONS.some((item) => item.value === method)) {
    throw new Error(`不支持的签名算法：${method}`)
  }

  const ttl = Number(ttlSeconds)
  if (!Number.isInteger(ttl) || ttl <= 0) {
    throw new Error('Token 有效期必须是正整数（秒）')
  }

  const baseNow = nowSeconds === undefined ? Date.now() / 1000 : Number(nowSeconds)
  if (!Number.isFinite(baseNow)) {
    throw new Error('无法获取当前时间，不能生成 Token')
  }

  const keyBytes = base64ToBytes(productKey)
  const et = Math.floor(baseNow) + ttl
  const res = buildResource(pid, device)
  const stringForSignature = buildStringForSignature({ et, method, res, version: TOKEN_VERSION })
  const digest = await hmacDigest(method, keyBytes, new TextEncoder().encode(stringForSignature))
  const sign = bytesToBase64(digest)

  const token = [
    `version=${encodeURIComponent(TOKEN_VERSION)}`,
    `res=${encodeURIComponent(res)}`,
    `et=${encodeURIComponent(String(et))}`,
    `method=${encodeURIComponent(method)}`,
    `sign=${encodeURIComponent(sign)}`,
  ].join('&')

  return {
    version: TOKEN_VERSION,
    res,
    et,
    method,
    sign,
    token,
    stringForSignature,
    encodedRes: encodeURIComponent(res),
    encodedSign: encodeURIComponent(sign),
    ttlSeconds: ttl,
    issuedAt: new Date((et - ttl) * 1000),
    expiresAt: new Date(et * 1000),
  }
}
