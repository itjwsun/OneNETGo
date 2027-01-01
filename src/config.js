export const ONENET_TEST_ORIGIN = 'https://wlw.csyyjt.cn:1667'
export const PROXY_PREFIX = '/__onenet_proxy'
export const PROXY_TARGET_HEADER = 'x-onenet-target'

export const TOKEN_VERSION = '2018-10-31'
export const THING_MODEL_VERSION = '1.0'
export const PROTOCOL = 'http'

export const DEFAULT_CONCURRENCY = 8
export const CONCURRENCY_OPTIONS = [1, 4, 8, 16, 32]
export const DISPATCH_MAX_RETRIES = 2
export const DISPATCH_RETRY_DELAY_MS = 300
export const DISPATCH_DETAIL_LIMIT = 40

export const METHOD_OPTIONS = [
  { value: 'sha1', label: 'HMAC-SHA1', note: '文档示例默认算法' },
  { value: 'sha256', label: 'HMAC-SHA256', note: '安全性更高' },
  { value: 'md5', label: 'HMAC-MD5', note: '兼容旧设备' },
]

export const DEFAULT_CONFIG = {
  productId: 'djKA6uVT4L',
  deviceName: '201909250110000000000010',
  productKey: 'i6tuCr3Tp/CwyrbgfDYKptagqs/r62SgOHbHDrnZdGE=',
  method: 'sha1',
  ttlSeconds: 3600,
}

export const DEFAULT_SYSTEM = {
  id: 'doc-test-system',
  name: '文档测试环境',
  baseUrl: ONENET_TEST_ORIGIN,
  viaProxy: true,
  products: [
    {
      id: 'doc-test-product',
      name: '文档示例产品',
      ...DEFAULT_CONFIG,
      thingModel: null,
      devices: [
        {
          id: 'doc-test-device',
          deviceName: DEFAULT_CONFIG.deviceName,
          propertySelected: true,
          eventSelected: true,
        },
      ],
    },
  ],
}
