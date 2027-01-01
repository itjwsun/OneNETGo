import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { test } from 'node:test'
import { createBatchEngine } from '../server/batchEngine.js'
import { createDeviceStore } from '../server/deviceStore.js'

const PRODUCT_KEY = 'i6tuCr3Tp/CwyrbgfDYKptagqs/r62SgOHbHDrnZdGE='

const THING_MODEL = {
  properties: [
    { identifier: 'status', name: 'status', dataType: { type: 'int32', specs: { min: 0, max: 100 } } },
    { identifier: 'type', name: 'type', dataType: { type: 'int32', specs: { min: 0, max: 9 } } },
  ],
  events: [
    {
      identifier: 'RolloverEvent',
      name: 'RolloverEvent',
      eventType: 'info',
      outputData: [
        { identifier: 'RolloverAccP', name: 'RolloverAccP', dataType: { type: 'int32', specs: { min: 0, max: 100 } } },
      ],
    },
  ],
}

async function makeWorkspace(deviceCount, { inlineDevices = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'onenet-batch-'))
  const system = {
    id: 'sys-1',
    name: '测试系统',
    baseUrl: 'https://example.com',
    viaProxy: true,
    products: [
      {
        id: 'product-1',
        name: '测试产品',
        productId: 'pid-1',
        productKey: PRODUCT_KEY,
        method: 'sha1',
        ttlSeconds: 3600,
        thingModel: THING_MODEL,
        devices: inlineDevices || [],
      },
    ],
  }
  await fs.mkdir(path.join(root, 'data'), { recursive: true })
  await fs.writeFile(
    path.join(root, 'data', 'platforms.json'),
    JSON.stringify({ version: 2, systems: [system] }),
    'utf8',
  )
  const store = createDeviceStore({ root })
  if (deviceCount > 0) {
    const names = Array.from({ length: deviceCount }, (_, index) => `dev-${index + 1}`)
    await store.importDevices('product-1', names, { mode: 'replace', systemId: 'sys-1' })
  }
  return { root, store }
}

function makeFetch({ delayMs = 0, failFirst = 0, onRequest } = {}) {
  const state = { inflight: 0, maxInflight: 0, requests: [], failuresLeft: failFirst }
  const fetchImpl = async (url, init) => {
    state.inflight += 1
    state.maxInflight = Math.max(state.maxInflight, state.inflight)
    const body = JSON.parse(init.body)
    state.requests.push({ url, token: init.headers.token, body })
    if (onRequest) onRequest({ url, body, state })
    try {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs))
      if (state.failuresLeft > 0) {
        state.failuresLeft -= 1
        return { ok: false, status: 500, text: async () => '{"errno":-1,"error":"internalServerError"}' }
      }
      return { ok: true, status: 200, text: async () => '{"errno":0,"data":{}}' }
    } finally {
      state.inflight -= 1
    }
  }
  return { fetchImpl, state }
}

async function waitFor(check, { timeoutMs = 8000, intervalMs = 15 } = {}) {
  const startedAt = Date.now()
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() - startedAt > timeoutMs) throw new Error('等待超时')
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

function baseSpec(overrides = {}) {
  return {
    kind: 'property',
    mode: 'random',
    scope: { systemId: 'sys-1', productRowIds: [] },
    concurrency: 4,
    ratePerSecond: 0,
    retryMax: 2,
    ...overrides,
  }
}

test('批量上报：并发不超限、每台设备生成唯一请求体、Token 正确', async () => {
  const { root, store } = await makeWorkspace(30)
  const { fetchImpl, state } = makeFetch()
  const engine = createBatchEngine({ root, store, fetchImpl })

  const preview = await engine.preview(baseSpec())
  assert.equal(preview.total, 30)
  assert.equal(preview.products[0].source, 'file')

  const task = await engine.start(baseSpec())
  const finalStatus = await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot && snapshot.status === 'completed' ? snapshot : null
  })

  assert.equal(finalStatus.counters.ok, 30)
  assert.equal(finalStatus.counters.fail, 0)
  assert.ok(state.maxInflight <= 4, `并发超限：${state.maxInflight}`)
  assert.equal(new Set(state.requests.map((item) => item.body.id)).size, 30)
  assert.equal(new Set(state.requests.map((item) => item.body.params.status.value)).size > 3, true)
  for (const request of state.requests) {
    assert.match(request.token, /^version=2018-10-31&res=products%2Fpid-1%2Fdevices%2Fdev-\d+&et=\d+&method=sha1&sign=/)
    assert.match(request.url, /^https:\/\/example\.com\/device\/thing\/property\/post\?topic=/)
  }
})

test('批量上报：平台错误会重试并计入重试次数', async () => {
  const { root, store } = await makeWorkspace(5)
  const { fetchImpl, state } = makeFetch({ failFirst: 3 })
  const engine = createBatchEngine({ root, store, fetchImpl })

  const task = await engine.start(baseSpec({ retryMax: 2, concurrency: 1 }))
  const finalStatus = await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot && snapshot.status === 'completed' ? snapshot : null
  })

  assert.equal(finalStatus.counters.ok + finalStatus.counters.fail, 5)
  assert.ok(finalStatus.counters.retries >= 2)
  assert.ok(state.requests.length >= 5)
})

test('批量上报：暂停后不再发送，继续后跑完', async () => {
  const { root, store } = await makeWorkspace(40)
  const { fetchImpl } = makeFetch({ delayMs: 12 })
  const engine = createBatchEngine({ root, store, fetchImpl })

  const task = await engine.start(baseSpec({ concurrency: 2 }))
  await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.counters.done >= 6
  })

  await engine.pause(task.id)
  const paused = await engine.status(task.id)
  assert.equal(paused.status, 'paused')
  const doneAtPause = paused.counters.done
  await new Promise((resolve) => setTimeout(resolve, 150))
  const stillPaused = await engine.status(task.id)
  assert.ok(stillPaused.counters.done - doneAtPause <= 2)

  await engine.resume(task.id)
  const finalStatus = await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.status === 'completed' ? snapshot : null
  })
  assert.equal(finalStatus.counters.ok + finalStatus.counters.fail, 40)
})

test('批量上报：停止后可从断点继续（不漏报）', async () => {
  const { root, store } = await makeWorkspace(30)
  const { fetchImpl } = makeFetch({ delayMs: 10 })
  const engine = createBatchEngine({ root, store, fetchImpl })

  const task = await engine.start(baseSpec({ concurrency: 2 }))
  await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.counters.done >= 6
  })
  const stopped = await engine.stop(task.id)
  assert.equal(stopped.status, 'stopped')

  const resumed = await engine.resume(task.id)
  const finalStatus = await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot && snapshot.status === 'completed' ? snapshot : null
  })
  assert.ok(finalStatus.counters.ok + finalStatus.counters.fail >= 30)
  assert.equal(resumed.kind, 'property')
})

test('批量上报：速率上限生效', async () => {
  const { root, store } = await makeWorkspace(20)
  const { fetchImpl } = makeFetch()
  const engine = createBatchEngine({ root, store, fetchImpl })

  const startedAt = Date.now()
  const task = await engine.start(baseSpec({ concurrency: 8, ratePerSecond: 20 }))
  await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.status === 'completed' ? snapshot : null
  })
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed >= 700, `速率限制未生效：${elapsed}ms`)
})

test('批量上报：事件模式下每个事件体都带新消息 ID', async () => {
  const { root, store } = await makeWorkspace(10)
  const { fetchImpl, state } = makeFetch()
  const engine = createBatchEngine({ root, store, fetchImpl })

  const task = await engine.start(baseSpec({ kind: 'event', eventIdentifier: 'RolloverEvent', concurrency: 3 }))
  await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.status === 'completed' ? snapshot : null
  })

  assert.equal(new Set(state.requests.map((item) => item.body.id)).size, 10)
  for (const request of state.requests) {
    assert.ok(request.body.params.RolloverEvent)
    assert.equal(typeof request.body.params.RolloverEvent.value.RolloverAccP, 'number')
    assert.match(request.url, /thing\/event\/post/)
  }
})

test('批量上报：内联设备名单也可直接上报', async () => {
  const inlineDevices = [
    { id: 'd1', deviceName: 'inline-1', propertySelected: true },
    { id: 'd2', deviceName: 'inline-2', propertySelected: true },
    { id: 'd3', deviceName: 'inline-3', propertySelected: false },
  ]
  const { root, store } = await makeWorkspace(0, { inlineDevices })
  const { fetchImpl, state } = makeFetch()
  const engine = createBatchEngine({ root, store, fetchImpl })

  const preview = await engine.preview(baseSpec())
  assert.equal(preview.total, 2)
  assert.equal(preview.products[0].source, 'inline')

  const task = await engine.start(baseSpec())
  await waitFor(async () => {
    const snapshot = await engine.status(task.id)
    return snapshot.status === 'completed' ? snapshot : null
  })
  assert.deepEqual(state.requests.map((item) => item.url.includes('inline-3')), [false, false])
})

test('批量上报：配置不完整时给出跳过原因', async () => {
  const { root, store } = await makeWorkspace(4)
  const configPath = path.join(root, 'data', 'platforms.json')
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'))
  config.systems[0].products[0].productKey = ''
  await fs.writeFile(configPath, JSON.stringify(config), 'utf8')

  const engine = createBatchEngine({ root, store, fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) })
  const preview = await engine.preview(baseSpec())
  assert.equal(preview.total, 0)
  assert.equal(preview.skipped.length, 1)
  await assert.rejects(() => engine.start(baseSpec()), /产品未填写产品 Key/)
})

test('批量上报：循环上报会重复发送且 Token 跨轮复用', async () => {
  const { root, store } = await makeWorkspace(5)
  const { fetchImpl, state } = makeFetch()
  const engine = createBatchEngine({ root, store, fetchImpl })

  const task = await engine.start(baseSpec({ concurrency: 2, repeatIntervalSeconds: 1 }))
  // 第二轮跑完后至少 10 次请求（5 台 × 2 轮）
  await waitFor(() => (state.requests.length >= 10 ? true : null), { timeoutMs: 8000 })
  await engine.stop(task.id)

  const distinctTokens = new Set(state.requests.map((request) => request.token))
  assert.equal(distinctTokens.size, 5, `Token 应跨轮复用，实际出现 ${distinctTokens.size} 种`)
  assert.ok(state.requests.length >= 10, `应跑不止一轮，实际请求数 ${state.requests.length}`)

  const snapshot = await engine.status(task.id)
  assert.equal(snapshot.status, 'stopped')
  assert.ok(snapshot.round >= 1)
})

test('批量上报：默认走内置 keep-alive 客户端（无 fetchImpl）', async () => {
  // 本地模拟 OneNET 服务，验证引擎在不传 fetchImpl 时能用内置客户端真实上报
  let received = 0
  const server = http.createServer((req, res) => {
    received += 1
    res.statusCode = 200
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ errno: 0, data: {} }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port

  const { root, store } = await makeWorkspace(8)
  const cfgPath = path.join(root, 'data', 'platforms.json')
  const cfg = JSON.parse(await fs.readFile(cfgPath, 'utf8'))
  cfg.systems[0].baseUrl = `http://127.0.0.1:${port}`
  await fs.writeFile(cfgPath, JSON.stringify(cfg), 'utf8')

  const engine = createBatchEngine({ root, store })
  try {
    const task = await engine.start(baseSpec({ concurrency: 4 }))
    const finalStatus = await waitFor(async () => {
      const snapshot = await engine.status(task.id)
      return snapshot && snapshot.status === 'completed' ? snapshot : null
    }, { timeoutMs: 15000 })
    assert.equal(finalStatus.counters.ok, 8)
    assert.equal(finalStatus.counters.fail, 0)
    assert.equal(received, 8)
  } finally {
    await new Promise((resolve) => {
      server.closeAllConnections?.()
      server.close(() => resolve())
    })
  }
})