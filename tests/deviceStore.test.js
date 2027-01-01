import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createDeviceStore } from '../server/deviceStore.js'
import { createDeviceToken } from '../server/token.js'
import { generateToken } from '../src/api/token.js'

const PRODUCT_KEY = 'i6tuCr3Tp/CwyrbgfDYKptagqs/r62SgOHbHDrnZdGE='

async function makeTempRoot() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'onenet-store-'))
}

test('服务端 Token 与浏览器端完全一致', async () => {
  for (const method of ['sha1', 'sha256', 'md5']) {
    const payload = {
      productId: 'djKA6uVT4L',
      deviceName: '201909250110000000000010',
      productKey: PRODUCT_KEY,
      method,
      ttlSeconds: 3600,
      nowSeconds: 1700000000,
    }
    const server = createDeviceToken(payload)
    const browser = await generateToken(payload)
    assert.equal(server.token, browser.token)
    assert.equal(server.et, browser.et)
    assert.equal(server.sign, browser.sign)
  }
})

test('设备名单：流式导入、去重、分页与选择标记', async () => {
  const root = await makeTempRoot()
  const store = createDeviceStore({ root, dir: 'devices' })

  const first = await store.importDevices(
    'product-a',
    (function* () {
      yield 'deviceName'
      yield 'dev-1'
      yield 'dev-2'
      yield 'dev-2'
      yield '{"deviceName":"dev-3"}'
      yield ''
    })(),
    { mode: 'replace', systemId: 'system-1' },
  )
  assert.equal(first.imported, 3)
  assert.equal(first.duplicated, 1)
  assert.equal(first.total, 3)

  const second = await store.importDevices('product-a', ['dev-3', 'dev-4'], {
    mode: 'append',
    systemId: 'system-1',
  })
  assert.equal(second.imported, 1)
  assert.equal(second.total, 4)

  const page = await store.readPage('product-a', { offset: 1, limit: 2 })
  assert.equal(page.total, 4)
  assert.deepEqual(
    page.items.map((item) => item.deviceName),
    ['dev-2', 'dev-3'],
  )

  const searched = await store.readPage('product-a', { offset: 0, limit: 10, query: 'dev-4' })
  assert.equal(searched.total, 1)
  assert.equal(searched.items[0].deviceName, 'dev-4')

  await store.setDefaults('product-a', { propertySelected: true, eventSelected: false })
  let eventDevices = []
  for await (const batch of store.iterateDevices('product-a', { kind: 'event' })) eventDevices.push(...batch)
  assert.equal(eventDevices.length, 0)

  await store.setDeviceFlags('product-a', [{ deviceName: 'dev-2', eventSelected: true }])
  eventDevices = []
  for await (const batch of store.iterateDevices('product-a', { kind: 'event' })) eventDevices.push(...batch)
  assert.deepEqual(
    eventDevices.map((item) => item.deviceName),
    ['dev-2'],
  )

  const metas = await store.listProducts()
  assert.equal(metas.length, 1)
  assert.equal(metas[0].count, 4)
  assert.equal(metas[0].systemId, 'system-1')

  await store.removeRoster('product-a')
  assert.equal((await store.listProducts()).length, 0)
})

test('设备名单：replaceDevices 保留选择标记', async () => {
  const root = await makeTempRoot()
  const store = createDeviceStore({ root, dir: 'devices' })
  const result = await store.replaceDevices(
    'product-b',
    [
      { deviceName: 'a', propertySelected: true, eventSelected: false },
      { deviceName: 'b', propertySelected: false, eventSelected: true },
      { deviceName: 'a' },
    ],
    { systemId: 'system-2' },
  )
  assert.equal(result.total, 2)

  const page = await store.readPage('product-b', { limit: 10 })
  assert.deepEqual(
    page.items.map((item) => [item.deviceName, item.propertySelected, item.eventSelected]),
    [
      ['a', true, false],
      ['b', false, true],
    ],
  )
})

test('设备名单：缓冲写入大批量不丢数据、首尾正确', async () => {
  const root = await makeTempRoot()
  const store = createDeviceStore({ root, dir: 'devices' })
  const count = 20000
  const names = Array.from({ length: count }, (_, index) => `bulk-${index + 1}`)

  const result = await store.importDevices('product-bulk', names, {
    mode: 'replace',
    systemId: 'system-bulk',
  })
  assert.equal(result.imported, count)
  assert.equal(result.total, count)

  const head = await store.readPage('product-bulk', { offset: 0, limit: 3 })
  assert.equal(head.total, count)
  assert.equal(head.items[0].deviceName, 'bulk-1')
  assert.equal(head.items[2].deviceName, 'bulk-3')

  const tail = await store.readPage('product-bulk', { offset: count - 1, limit: 3 })
  assert.equal(tail.items[0].deviceName, `bulk-${count}`)
  assert.equal(tail.items.length, 1)

  // 去重：重复导入同名设备不增加总数
  const again = await store.importDevices('product-bulk', ['bulk-1', 'bulk-2', 'new-1'], {
    mode: 'append',
    systemId: 'system-bulk',
  })
  assert.equal(again.imported, 1)
  assert.equal(again.total, count + 1)
})