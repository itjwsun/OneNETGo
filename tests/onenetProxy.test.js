import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PROXY_PREFIX, PROXY_TARGET_HEADER } from '../src/config.js'
import {
  buildUpstreamUrl,
  isProxyPath,
  resolveTargetBase,
} from '../server/onenetProxy.js'

describe('动态代理辅助函数', () => {
  it('isProxyPath 仅匹配代理前缀边界', () => {
    assert.equal(PROXY_PREFIX, '/__onenet_proxy')
    assert.equal(PROXY_TARGET_HEADER, 'x-onenet-target')
    assert.equal(isProxyPath('/__onenet_proxy'), true)
    assert.equal(isProxyPath('/__onenet_proxy?x=1'), true)
    assert.equal(isProxyPath('/__onenet_proxy/device/thing/property/post?topic=a'), true)
    assert.equal(isProxyPath('/__onenet_proxy_evil/device'), false)
    assert.equal(isProxyPath('/api/device/thing/property/post'), false)
    assert.equal(isProxyPath(''), false)
    assert.equal(isProxyPath(undefined), false)
  })

  it('resolveTargetBase 解码并校验目标平台地址', () => {
    assert.equal(
      resolveTargetBase(encodeURIComponent('https://192.168.1.10:1667/')),
      'https://192.168.1.10:1667',
    )
    assert.equal(
      resolveTargetBase([encodeURIComponent('http://10.0.0.5:8080/onenet/')]),
      'http://10.0.0.5:8080/onenet',
    )
    assert.equal(
      resolveTargetBase(encodeURIComponent('https://wlw.csyyjt.cn:1667')),
      'https://wlw.csyyjt.cn:1667',
    )

    assert.throws(() => resolveTargetBase(undefined), /缺少目标平台地址/)
    assert.throws(() => resolveTargetBase('   '), /缺少目标平台地址/)
    assert.throws(() => resolveTargetBase('%E0%A4%A'), /编码无效/)
    assert.throws(() => resolveTargetBase('not-a-url'), /格式不正确/)
    assert.throws(() => resolveTargetBase(encodeURIComponent('ftp://example.com')), /http\/https/)
    assert.throws(
      () => resolveTargetBase(encodeURIComponent('https://user:pass@example.com')),
      /用户名或密码/,
    )
    assert.throws(
      () => resolveTargetBase(encodeURIComponent('https://example.com/?a=1')),
      /查询参数或锚点/,
    )
    assert.throws(
      () => resolveTargetBase(encodeURIComponent('https://example.com/#top')),
      /查询参数或锚点/,
    )
  })

  it('buildUpstreamUrl 拼接目标前缀与上报路径', () => {
    const direct = buildUpstreamUrl(
      encodeURIComponent('https://192.168.1.10:1667'),
      '/device/thing/property/post?topic=%24sys%2Fpid%2Fdev%2Fthing%2Fproperty%2Fpost&protocol=http',
    )
    assert.equal(direct.origin, 'https://192.168.1.10:1667')
    assert.equal(direct.pathname, '/device/thing/property/post')
    assert.equal(direct.searchParams.get('topic'), '$sys/pid/dev/thing/property/post')
    assert.equal(direct.searchParams.get('protocol'), 'http')

    const prefixed = buildUpstreamUrl(
      encodeURIComponent('http://10.0.0.5:8080/onenet/'),
      'device/thing/event/post?topic=t&protocol=http',
    )
    assert.equal(prefixed.origin, 'http://10.0.0.5:8080')
    assert.equal(prefixed.pathname, '/onenet/device/thing/event/post')
    assert.equal(prefixed.searchParams.get('topic'), 't')

    const root = buildUpstreamUrl(encodeURIComponent('https://example.com'), '')
    assert.equal(root.pathname, '/')

    assert.throws(() => buildUpstreamUrl('', '/device/thing/property/post'), /缺少目标平台地址/)
  })
})
