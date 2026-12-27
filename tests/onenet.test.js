import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { describe, it } from 'node:test'
import {
  buildReportUrl,
  buildTopic,
  getErrorHint,
  getErrorLabel,
  sendThingReport,
  shouldUseProxy,
  validateBaseUrl,
} from '../src/api/onenet.js'
import { generateToken } from '../src/api/token.js'

const DOC_PRODUCT_ID = 'djKA6uVT4L'
const DOC_DEVICE_NAME = '201909250110000000000010'
const DOC_PRODUCT_KEY = 'i6tuCr3Tp/CwyrbgfDYKptagqs/r62SgOHbHDrnZdGE='

function docConfig(overrides = {}) {
  return {
    productId: DOC_PRODUCT_ID,
    deviceName: DOC_DEVICE_NAME,
    productKey: DOC_PRODUCT_KEY,
    ttlSeconds: 3600,
    nowSeconds: 1715610135,
    ...overrides,
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('generateToken 接口鉴权', () => {
  it('与文档截图中的 Token 示例完全一致', async () => {
    const info = await generateToken(docConfig({ method: 'sha1' }))

    assert.equal(info.et, 1715613735)
    assert.equal(info.res, 'products/djKA6uVT4L/devices/201909250110000000000010')
    assert.equal(
      info.stringForSignature,
      '1715613735\nsha1\nproducts/djKA6uVT4L/devices/201909250110000000000010\n2018-10-31',
    )
    assert.equal(info.sign, 'ZK0dYnEbliLyPJRTDYJ5+eMWmN4=')
    assert.equal(info.encodedSign, 'ZK0dYnEbliLyPJRTDYJ5%2BeMWmN4%3D')
    assert.equal(
      info.token,
      'version=2018-10-31&res=products%2FdjKA6uVT4L%2Fdevices%2F201909250110000000000010&et=1715613735&method=sha1&sign=ZK0dYnEbliLyPJRTDYJ5%2BeMWmN4%3D',
    )
  })

  it('HMAC-MD5 / SHA1 / SHA256 结果与 Node crypto 一致', async () => {
    for (const method of ['md5', 'sha1', 'sha256']) {
      const info = await generateToken(docConfig({ method, ttlSeconds: 600, nowSeconds: 1800000000 }))
      const expected = crypto
        .createHmac(method, Buffer.from(DOC_PRODUCT_KEY, 'base64'))
        .update(info.stringForSignature, 'utf8')
        .digest('base64')

      assert.equal(info.sign, expected, `method=${method}`)
      assert.equal(info.encodedSign, encodeURIComponent(expected), `method=${method}`)
      assert.equal(info.et, 1800000600)
    }
  })

  it('长度超过 HMAC 分块大小的 Key 也能正确签名', async () => {
    const longKey = crypto.randomBytes(80).toString('base64')
    for (const method of ['md5', 'sha1', 'sha256']) {
      const info = await generateToken(docConfig({ productKey: longKey, method }))
      const expected = crypto
        .createHmac(method, Buffer.from(longKey, 'base64'))
        .update(info.stringForSignature, 'utf8')
        .digest('base64')

      assert.equal(info.sign, expected, `method=${method}`)
    }
  })

  it('对 res 与 sign 中的特殊字符进行 URL 编码', async () => {
    const deviceName = '站 1/+?%#&='
    const info = await generateToken(
      docConfig({ productId: 'pid 1', deviceName, method: 'sha1' }),
    )

    assert.equal(info.res, `products/pid 1/devices/${deviceName}`)
    const pairs = Object.fromEntries(
      info.token.split('&').map((pair) => {
        const index = pair.indexOf('=')
        return [pair.slice(0, index), pair.slice(index + 1)]
      }),
    )
    assert.equal(pairs.version, '2018-10-31')
    assert.equal(decodeURIComponent(pairs.res), info.res)
    assert.equal(pairs.et, String(info.et))
    assert.equal(pairs.method, 'sha1')
    assert.equal(decodeURIComponent(pairs.sign), info.sign)
    assert.ok(!pairs.res.includes('/'))
    assert.ok(!pairs.sign.includes('+') && !pairs.sign.includes('='))
  })

  it('校验必填参数与非法输入', async () => {
    await assert.rejects(() => generateToken(docConfig({ productId: '  ' })), /产品 ID/)
    await assert.rejects(() => generateToken(docConfig({ deviceName: '' })), /设备名称/)
    await assert.rejects(() => generateToken(docConfig({ productKey: 'not-base64!' })), /Base64/)
    await assert.rejects(() => generateToken(docConfig({ ttlSeconds: 0 })), /正整数/)
    await assert.rejects(() => generateToken(docConfig({ ttlSeconds: 1.5 })), /正整数/)
    await assert.rejects(() => generateToken(docConfig({ method: 'sha512' })), /不支持的签名算法/)
  })
})

describe('上报接口构造与响应处理', () => {
  it('构造属性与事件上报路径、topic 与 URL', () => {
    assert.equal(
      buildTopic(DOC_PRODUCT_ID, DOC_DEVICE_NAME, 'property'),
      '$sys/djKA6uVT4L/201909250110000000000010/thing/property/post',
    )
    assert.equal(
      buildTopic(DOC_PRODUCT_ID, DOC_DEVICE_NAME, 'event'),
      '$sys/djKA6uVT4L/201909250110000000000010/thing/event/post',
    )

    const url = buildReportUrl({
      baseUrl: '/api/',
      productId: DOC_PRODUCT_ID,
      deviceName: DOC_DEVICE_NAME,
      kind: 'property',
    })
    const parsed = new URL(url, 'http://localhost')
    assert.equal(parsed.pathname, '/api/device/thing/property/post')
    assert.equal(
      parsed.searchParams.get('topic'),
      '$sys/djKA6uVT4L/201909250110000000000010/thing/property/post',
    )
    assert.equal(parsed.searchParams.get('protocol'), 'http')
  })

  it('发送属性上报：请求格式正确并识别 errno=0 成功', async () => {
    let captured
    const fetchImpl = async (url, options) => {
      captured = { url, options }
      return jsonResponse({ errno: 0, error: 'succ' })
    }
    const payload = {
      id: '17005',
      version: '1.0',
      params: {
        STCD: { value: DOC_DEVICE_NAME },
        CODMN: { value: 9.56 },
        PH: { value: 7.0 },
        TM: { value: 1707109924 },
      },
    }

    const result = await sendThingReport({
      baseUrl: '/api',
      ...docConfig({ method: 'sha1' }),
      kind: 'property',
      payload,
      fetchImpl,
    })

    assert.equal(result.ok, true)
    assert.equal(result.errno, 0)
    assert.equal(result.httpStatus, 200)
    assert.equal(captured.options.method, 'POST')
    assert.equal(captured.options.headers['Content-Type'], 'application/json')
    assert.equal(captured.options.headers.token, result.tokenInfo.token)
    assert.equal(captured.options.body, JSON.stringify(payload))

    const parsed = new URL(captured.url, 'http://localhost')
    assert.equal(parsed.pathname, '/api/device/thing/property/post')
    assert.equal(
      parsed.searchParams.get('topic'),
      '$sys/djKA6uVT4L/201909250110000000000010/thing/property/post',
    )
    assert.equal(parsed.searchParams.get('protocol'), 'http')
  })

  it('发送事件上报：识别 errno=2 鉴权错误并给出中文说明', async () => {
    const fetchImpl = async () =>
      jsonResponse({ errno: 2, error: 'authPermissionDeny: Auth Failed, code = 1108' })

    const result = await sendThingReport({
      baseUrl: '/api',
      ...docConfig(),
      kind: 'event',
      payload: {
        id: '123',
        version: '1.0',
        params: {
          content: {
            value: { alarmId: 123, level: 1, alarmName: '水位过高', alarmText: '超限10' },
          },
        },
      },
      fetchImpl,
    })

    assert.equal(result.ok, false)
    assert.equal(result.errno, 2)
    assert.equal(result.errorLabel, '鉴权失败')
    assert.match(result.hint, /签名未通过/)
    assert.equal(result.failure.code, 'ONENET_ERROR')
  })

  it('处理非 JSON 响应、HTTP 错误、网络错误与超时', async () => {
    const baseArgs = {
      baseUrl: '/api',
      ...docConfig(),
      kind: 'property',
      payload: { id: '1', version: '1.0', params: {} },
    }

    const nonJson = await sendThingReport({
      ...baseArgs,
      fetchImpl: async () => new Response('<html>bad gateway</html>', { status: 200 }),
    })
    assert.equal(nonJson.ok, false)
    assert.equal(nonJson.failure.code, 'INVALID_RESPONSE')
    assert.equal(nonJson.rawText, '<html>bad gateway</html>')

    const httpError = await sendThingReport({
      ...baseArgs,
      fetchImpl: async () => jsonResponse({ errno: 1, error: 'internalServerError' }, 500),
    })
    assert.equal(httpError.ok, false)
    assert.equal(httpError.httpStatus, 500)
    assert.equal(httpError.failure.code, 'HTTP_ERROR')

    const networkError = await sendThingReport({
      ...baseArgs,
      fetchImpl: async () => {
        throw new TypeError('fetch failed')
      },
    })
    assert.equal(networkError.ok, false)
    assert.equal(networkError.failure.code, 'NETWORK_ERROR')
    assert.equal(networkError.httpStatus, null)

    const timeout = await sendThingReport({
      ...baseArgs,
      timeoutMs: 10,
      fetchImpl: (_url, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => {
            const error = new Error('aborted')
            error.name = 'AbortError'
            reject(error)
          })
        }),
    })
    assert.equal(timeout.ok, false)
    assert.equal(timeout.failure.code, 'TIMEOUT')
  })

  it('映射文档中的错误码', () => {
    assert.equal(getErrorLabel('parameterRequired: token/topic/protocol must need'), '缺少请求参数')
    assert.equal(getErrorLabel('setPropertyFailed'), '设备属性设置失败')
    assert.equal(getErrorLabel(''), '')
    assert.match(getErrorHint('Auth Failed, code = 1104'), /过期/)
    assert.match(getErrorHint('无法访问目标平台：ECONNREFUSED'), /网络连通性/)
    assert.match(getErrorHint('目标平台响应超时'), /超时/)
  })
})

describe('多平台地址校验与动态代理', () => {
  it('validateBaseUrl 规范化合法地址并拒绝非法输入', () => {
    assert.equal(validateBaseUrl('  https://192.168.1.10:1667///  '), 'https://192.168.1.10:1667')
    assert.equal(
      validateBaseUrl('http://example.com:8080/onenet/'),
      'http://example.com:8080/onenet',
    )
    assert.equal(validateBaseUrl('/api/'), '/api')

    assert.throws(() => validateBaseUrl(''), /请填写平台接口地址/)
    assert.throws(() => validateBaseUrl('ftp://example.com'), /http:\/\/、https:\/\/ 或 \//)
    assert.throws(() => validateBaseUrl('example.com:1667'), /http:\/\/、https:\/\/ 或 \//)
    assert.throws(() => validateBaseUrl('//example.com'), /http:\/\/、https:\/\/ 或 \//)
    assert.throws(() => validateBaseUrl('https://user:pass@example.com'), /用户名或密码/)
    assert.throws(() => validateBaseUrl('https://example.com?a=1'), /查询参数或锚点/)
    assert.throws(() => validateBaseUrl('https://example.com#hash'), /查询参数或锚点/)
  })

  it('shouldUseProxy 按开关、相对地址与同源关系判断', () => {
    assert.equal(shouldUseProxy('https://a.example.com:1667', { viaProxy: true }), true)
    assert.equal(shouldUseProxy('https://a.example.com:1667', { viaProxy: false }), false)
    assert.equal(shouldUseProxy('/api', { viaProxy: true }), false)
    assert.equal(
      shouldUseProxy('https://a.example.com:1667', {
        viaProxy: true,
        pageOrigin: 'http://127.0.0.1:5173',
      }),
      true,
    )
    assert.equal(
      shouldUseProxy('http://127.0.0.1:5173/prefix', {
        viaProxy: true,
        pageOrigin: 'http://127.0.0.1:5173',
      }),
      false,
    )
    assert.equal(
      shouldUseProxy('http://127.0.0.1:5173/prefix', {
        viaProxy: false,
        pageOrigin: 'http://127.0.0.1:5173',
      }),
      false,
    )
  })

  it('代理模式经 /__onenet_proxy 转发并携带目标平台头', async () => {
    let captured
    const fetchImpl = async (url, options) => {
      captured = { url, options }
      return jsonResponse({ errno: 0, error: 'succ' })
    }
    const payload = { id: '1', version: '1.0', params: { STCD: { value: 'station-1' } } }

    const result = await sendThingReport({
      baseUrl: 'https://192.168.1.10:1667/onenet/',
      ...docConfig({ method: 'sha1' }),
      kind: 'property',
      payload,
      proxy: true,
      fetchImpl,
    })

    assert.equal(result.ok, true)
    assert.equal(result.request.proxied, true)
    assert.equal(result.request.transportUrl, captured.url)
    assert.ok(captured.url.startsWith('/__onenet_proxy/device/thing/property/post?'))
    assert.equal(
      captured.options.headers['x-onenet-target'],
      encodeURIComponent('https://192.168.1.10:1667/onenet'),
    )
    assert.equal(captured.options.headers['Content-Type'], 'application/json')
    assert.equal(captured.options.headers.token, result.tokenInfo.token)
    assert.equal(captured.options.body, JSON.stringify(payload))

    const logical = new URL(result.request.url)
    assert.equal(logical.origin, 'https://192.168.1.10:1667')
    assert.equal(logical.pathname, '/onenet/device/thing/property/post')
    assert.equal(
      logical.searchParams.get('topic'),
      '$sys/djKA6uVT4L/201909250110000000000010/thing/property/post',
    )
    assert.equal(logical.searchParams.get('protocol'), 'http')

    const transport = new URL(captured.url, 'http://localhost')
    assert.equal(transport.searchParams.get('topic'), logical.searchParams.get('topic'))
    assert.equal(transport.searchParams.get('protocol'), 'http')
  })

  it('直连模式不携带代理头且请求逻辑地址', async () => {
    let captured
    const fetchImpl = async (url, options) => {
      captured = { url, options }
      return jsonResponse({ errno: 0, error: 'succ' })
    }

    const result = await sendThingReport({
      baseUrl: 'https://platform.example.com:1667',
      ...docConfig({ method: 'sha1' }),
      kind: 'event',
      payload: { id: '1', version: '1.0', params: {} },
      proxy: false,
      fetchImpl,
    })

    assert.equal(result.ok, true)
    assert.equal(result.request.proxied, false)
    assert.equal(captured.options.headers['x-onenet-target'], undefined)
    assert.equal(captured.url, result.request.url)
    assert.ok(captured.url.startsWith('https://platform.example.com:1667/device/thing/event/post?'))
  })
})
