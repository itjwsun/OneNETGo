import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_SYSTEM } from '../src/config.js'
import {
  STORAGE_KEY,
  STORAGE_VERSION,
  createDefaultSystem,
  createDevice,
  createProduct,
  createSystem,
  createTargetConfig,
  getHierarchyStats,
  getPlatformHost,
  loadPlatformState,
  normalizeDevice,
  normalizeProduct,
  normalizeSystem,
  savePlatformState,
} from '../src/platforms.js'
import {
  BUILTIN_THING_MODEL,
  getEffectiveThingModel,
  parseThingModelJson,
} from '../src/thingModel.js'

function collectTargets(systems) {
  const list = []
  for (const system of systems) {
    for (const product of system.products) {
      for (const device of product.devices) list.push(createTargetConfig(system, product, device))
    }
  }
  return list
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    dump() {
      return Object.fromEntries(map)
    },
  }
}

describe('多系统 / 多产品 / 多设备配置与持久化', () => {
  it('无存储或数据损坏时回退到默认文档测试系统', () => {
    const invalidValues = [
      null,
      undefined,
      memoryStorage(),
      memoryStorage({ [STORAGE_KEY]: '{bad json' }),
      memoryStorage({ [STORAGE_KEY]: '{"systems":[]}' }),
    ]
    for (const storage of invalidValues) {
      const state = loadPlatformState(storage)
      assert.equal(state.systems.length, 1)
      const [system] = state.systems
      assert.equal(state.activeSystemId, system.id)
      assert.equal(state.activeProductId, system.products[0].id)
      assert.equal(state.activeDeviceId, system.products[0].devices[0].id)
      assert.equal(system.id, DEFAULT_SYSTEM.id)
      assert.equal(system.name, '文档测试环境')
      assert.equal(system.baseUrl, DEFAULT_SYSTEM.baseUrl)
      assert.equal(system.viaProxy, true)
      assert.equal(system.products.length, 1)
      assert.equal(system.products[0].id, DEFAULT_SYSTEM.products[0].id)
      assert.equal(system.products[0].productId, DEFAULT_SYSTEM.products[0].productId)
      assert.equal(system.products[0].devices.length, 1)
      assert.equal(system.products[0].devices[0].deviceName, DEFAULT_SYSTEM.products[0].deviceName)
      assert.equal(system.products[0].devices[0].propertySelected, true)
    }
  })

  it('normalizeSystem / normalizeProduct / normalizeDevice 填充默认值并纠正非法字段', () => {
    const system = normalizeSystem(
      {
        name: '  系统 A  ',
        baseUrl: ' https://a.example.com:1667/ ',
        viaProxy: false,
        products: [],
      },
      3,
    )
    assert.ok(system.id)
    assert.equal(system.name, '系统 A')
    assert.equal(system.baseUrl, 'https://a.example.com:1667/')
    assert.equal(system.viaProxy, false)
    assert.equal(system.products.length, 1)
    assert.equal(system.products[0].name, '产品 1')

    const product = normalizeProduct(
      {
        name: '  产品 A  ',
        productId: ' pid ',
        productKey: ' key ',
        method: 'SHA256',
        ttlSeconds: '600',
        devices: [],
      },
      2,
    )
    assert.ok(product.id)
    assert.equal(product.name, '产品 A')
    assert.equal(product.productId, 'pid')
    assert.equal(product.productKey, 'key')
    assert.equal(product.method, 'sha256')
    assert.equal(product.ttlSeconds, 600)
    assert.equal(product.thingModel, null)
    assert.equal(product.devices.length, 1)
    assert.equal(product.devices[0].deviceName, '')
    assert.equal(product.devices[0].propertySelected, true)

    const fallback = normalizeSystem(
      {
        products: [
          {
            method: 'rsa',
            ttlSeconds: -5,
            devices: [{ id: 'dup', deviceName: ' dev ', selected: false }, { id: 'dup', deviceName: 'dev2' }],
          },
        ],
      },
      1,
    )
    const fallbackProduct = fallback.products[0]
    assert.equal(fallback.name, '系统 2')
    assert.equal(fallback.viaProxy, true)
    assert.equal(fallbackProduct.name, '产品 1')
    assert.equal(fallbackProduct.method, 'sha1')
    assert.equal(fallbackProduct.ttlSeconds, 3600)
    assert.equal(fallbackProduct.devices[0].deviceName, 'dev')
    assert.equal(fallbackProduct.devices[0].propertySelected, false)
    assert.equal(fallbackProduct.devices[1].propertySelected, true)
    assert.notEqual(fallbackProduct.devices[0].id, fallbackProduct.devices[1].id)

    assert.ok(normalizeDevice(null).id)
    assert.equal(normalizeDevice({ selected: false }).propertySelected, false)
  })

  it('createSystem / createProduct / createDevice 与默认系统返回独立配置', () => {
    const createdSystem = createSystem({ name: '生产系统', baseUrl: 'https://10.0.0.8:1667' })
    assert.equal(createdSystem.name, '生产系统')
    assert.equal(createdSystem.baseUrl, 'https://10.0.0.8:1667')
    assert.equal(createdSystem.viaProxy, true)
    assert.notEqual(createdSystem.id, DEFAULT_SYSTEM.id)
    assert.equal(createdSystem.products.length, 1)
    assert.equal(createdSystem.products[0].name, '默认产品')
    assert.equal(createdSystem.products[0].devices.length, 1)

    const createdProduct = createProduct({ name: '新产品 A', productId: 'pid-a' })
    assert.equal(createdProduct.name, '新产品 A')
    assert.equal(createdProduct.productId, 'pid-a')
    assert.equal(createdProduct.method, 'sha1')
    assert.equal(createdProduct.ttlSeconds, 3600)
    assert.equal(createdProduct.devices.length, 1)
    assert.notEqual(createdProduct.id, createdSystem.products[0].id)

    const createdDevice = createDevice({ deviceName: 'dev-a' })
    assert.equal(createdDevice.deviceName, 'dev-a')
    assert.equal(createdDevice.propertySelected, true)
    assert.notEqual(createdDevice.id, createdProduct.devices[0].id)

    const first = createDefaultSystem()
    const second = createDefaultSystem()
    first.baseUrl = 'https://mutated.example.com'
    first.products[0].devices[0].deviceName = 'mutated'
    assert.equal(second.baseUrl, DEFAULT_SYSTEM.baseUrl)
    assert.equal(second.products[0].devices[0].deviceName, DEFAULT_SYSTEM.products[0].deviceName)
  })

  it('保存并重新读取三级配置，保留当前选中节点与设备勾选', () => {
    const storage = memoryStorage()
    const uploaded = parseThingModelJson(
      JSON.stringify({
        properties: [
          {
            identifier: 'noise',
            name: '噪声值',
            dataType: { type: 'float', specs: { min: '-999', max: '99999' } },
          },
        ],
      }),
      'model-test.json',
    )
    const state = {
      activeSystemId: 'system-b',
      activeProductId: 'product-b2',
      activeDeviceId: 'device-b2-2',
      systems: [
        normalizeSystem({
          id: 'system-a',
          name: '系统 A',
          baseUrl: 'https://a.example.com:1667',
          viaProxy: true,
          products: [
            {
              id: 'product-a1',
              name: '产品 A1',
              productId: 'pidA',
              productKey: 'keyA',
              method: 'sha1',
              ttlSeconds: 3600,
              devices: [
                { id: 'device-a1-1', deviceName: 'devA1', selected: true },
                { id: 'device-a1-2', deviceName: 'devA2', selected: false },
              ],
            },
            {
              id: 'product-a2',
              name: '产品 A2',
              productId: 'pidA2',
              productKey: 'keyA2',
              method: 'md5',
              ttlSeconds: 1200,
              devices: [{ id: 'device-a2-1', deviceName: 'devA3', selected: true }],
            },
          ],
        }),
        normalizeSystem({
          id: 'system-b',
          name: '系统 B',
          baseUrl: 'http://192.168.1.20:8080/prefix',
          viaProxy: false,
          products: [
            {
              id: 'product-b1',
              name: '产品 B1',
              productId: 'pidB1',
              productKey: 'keyB1',
              method: 'sha256',
              ttlSeconds: 7200,
              devices: [{ id: 'device-b1-1', deviceName: 'devB1', selected: false }],
            },
            {
              id: 'product-b2',
              name: '产品 B2',
              productId: 'pidB2',
              productKey: 'keyB2',
              method: 'sha1',
              ttlSeconds: 900,
              thingModel: uploaded,
              devices: [
                { id: 'device-b2-1', deviceName: 'devB2', selected: true },
                { id: 'device-b2-2', deviceName: 'devB3', selected: true },
              ],
            },
          ],
        }),
      ],
    }

    assert.equal(savePlatformState(state, storage), true)
    const saved = JSON.parse(storage.dump()[STORAGE_KEY])
    assert.equal(saved.version, STORAGE_VERSION)
    assert.equal(saved.activeSystemId, 'system-b')
    assert.equal(saved.activeProductId, 'product-b2')
    assert.equal(saved.activeDeviceId, 'device-b2-2')
    assert.equal(saved.systems.length, 2)
    assert.equal(saved.systems[0].products.length, 2)
    assert.equal(saved.systems[1].products[1].thingModel.fileName, 'model-test.json')

    const loaded = loadPlatformState(storage)
    assert.deepEqual(loaded, state)
  })

  it('读取时修复重复 id、无效当前节点并回退到首个可用项', () => {
    const storage = memoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        version: STORAGE_VERSION,
        activeSystemId: 'missing',
        activeProductId: 'missing',
        activeDeviceId: 'missing',
        systems: [
          {
            id: 'same-system',
            name: '系统 1',
            products: [
              { id: 'same-product', name: '产品 1', devices: [{ id: 'same-device', deviceName: 'dev1' }] },
              { id: 'same-product', name: '产品 2', devices: [{ id: 'same-device', deviceName: 'dev2' }] },
            ],
          },
          {
            id: 'same-system',
            name: '系统 2',
            products: [
              { id: 'same-product', name: '产品 3', devices: [{ id: 'same-device', deviceName: 'dev3' }] },
            ],
          },
        ],
      }),
    })

    const loaded = loadPlatformState(storage)
    assert.equal(loaded.systems.length, 2)
    assert.notEqual(loaded.systems[0].id, loaded.systems[1].id)
    assert.equal(loaded.activeSystemId, loaded.systems[0].id)
    assert.notEqual(loaded.systems[0].products[0].id, loaded.systems[0].products[1].id)
    assert.equal(loaded.activeProductId, loaded.systems[0].products[0].id)
    assert.notEqual(
      loaded.systems[0].products[0].devices[0].id,
      loaded.systems[0].products[1].devices[0].id,
    )
    assert.notEqual(
      loaded.systems[0].products[0].devices[0].id,
      loaded.systems[1].products[0].devices[0].id,
    )
    assert.equal(loaded.activeDeviceId, loaded.systems[0].products[0].devices[0].id)

    const targetIds = collectTargets(loaded.systems).map((target) => target.id)
    assert.equal(new Set(targetIds).size, 3)
  })

  it('旧版扁平平台数据自动迁移为系统 / 产品 / 设备三级结构', () => {
    const storage = memoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        version: 1,
        activePlatformId: 'legacy-b',
        platforms: [
          {
            id: 'legacy-a',
            name: '旧平台 A',
            baseUrl: 'https://old-a.example.com:1667',
            viaProxy: true,
            productId: 'pid-old-a',
            productKey: 'key-old-a',
            method: 'sha256',
            ttlSeconds: 600,
            deviceName: 'dev-old-a',
            selected: true,
          },
          {
            id: 'legacy-b',
            name: '',
            baseUrl: 'http://10.0.0.9:8080',
            viaProxy: false,
            productId: 'pid-old-b',
            productKey: 'key-old-b',
            method: 'invalid',
            ttlSeconds: -1,
            deviceName: 'dev-old-b',
            selected: false,
            thingModel: { properties: [{ identifier: '' }] },
          },
        ],
      }),
    })

    const loaded = loadPlatformState(storage)
    assert.equal(loaded.systems.length, 2)
    assert.equal(loaded.activeSystemId, 'legacy-b')
    const [first, second] = loaded.systems
    assert.equal(first.id, 'legacy-a')
    assert.equal(first.name, '旧平台 A')
    assert.equal(first.baseUrl, 'https://old-a.example.com:1667')
    assert.equal(first.products.length, 1)
    assert.equal(first.products[0].name, 'pid-old-a')
    assert.equal(first.products[0].productId, 'pid-old-a')
    assert.equal(first.products[0].productKey, 'key-old-a')
    assert.equal(first.products[0].method, 'sha256')
    assert.equal(first.products[0].ttlSeconds, 600)
    assert.equal(first.products[0].devices[0].deviceName, 'dev-old-a')
    assert.equal(first.products[0].devices[0].propertySelected, true)
    assert.equal(loaded.activeProductId, second.products[0].id)
    assert.equal(loaded.activeDeviceId, second.products[0].devices[0].id)

    assert.equal(second.name, '系统 2')
    assert.equal(second.viaProxy, false)
    assert.equal(second.products[0].productId, 'pid-old-b')
    assert.equal(second.products[0].method, 'sha1')
    assert.equal(second.products[0].ttlSeconds, 3600)
    assert.equal(second.products[0].thingModel, null)
    assert.equal(second.products[0].devices[0].propertySelected, false)
    assert.equal(getEffectiveThingModel(second.products[0]), BUILTIN_THING_MODEL)
    assert.equal(getEffectiveThingModel(first.products[0]), BUILTIN_THING_MODEL)
  })

  it('保存并读取各产品上传的物模型，缺失或损坏时回退内置示例', () => {
    const uploaded = parseThingModelJson(
      JSON.stringify({
        properties: [
          {
            identifier: 'noise',
            name: '噪声值',
            dataType: { type: 'float', specs: { min: '-999', max: '99999' } },
          },
        ],
        events: [
          {
            identifier: 'content',
            name: '告警',
            outputData: [{ identifier: 'alarmName', dataType: { type: 'string', specs: { length: '256' } } }],
          },
        ],
      }),
      'model-test.json',
    )
    const system = normalizeSystem({
      id: 'system-model',
      products: [
        {
          id: 'product-model',
          name: '模型产品',
          thingModel: uploaded,
          devices: [{ id: 'device-model', deviceName: 'dev-model' }],
        },
      ],
    })
    assert.equal(system.products[0].thingModel.fileName, 'model-test.json')

    const storage = memoryStorage()
    assert.equal(savePlatformState({ systems: [system] }, storage), true)
    const saved = JSON.parse(storage.dump()[STORAGE_KEY])
    assert.equal(saved.systems[0].products[0].thingModel.fileName, 'model-test.json')
    const loaded = loadPlatformState(storage)
    assert.deepEqual(loaded.systems[0].products[0].thingModel, uploaded)

    const corruptStorage = memoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        version: STORAGE_VERSION,
        systems: [
          {
            id: 'broken-system',
            name: '损坏模型',
            products: [
              {
                id: 'broken-product',
                name: '损坏产品',
                thingModel: { properties: [{ identifier: '' }] },
                devices: [{ id: 'broken-device', deviceName: 'dev-broken' }],
              },
            ],
          },
        ],
      }),
    })
    const corrupt = loadPlatformState(corruptStorage)
    assert.equal(corrupt.systems[0].products[0].thingModel, null)
    assert.equal(getEffectiveThingModel(corrupt.systems[0].products[0]), BUILTIN_THING_MODEL)
  })

  it('createTargetConfig / collectTargets / getHierarchyStats 合并层次字段并统计', () => {
    const uploaded = parseThingModelJson(
      JSON.stringify({
        properties: [
          {
            identifier: 'temp',
            name: '温度',
            dataType: { type: 'float', specs: { min: '-40', max: '80' } },
          },
        ],
      }),
      'model-target.json',
    )
    const systems = [
      normalizeSystem({
        id: 'sys-1',
        name: '一号系统',
        baseUrl: 'https://one.example.com:1667',
        viaProxy: false,
        products: [
          {
            id: 'prod-1',
            name: '产品一',
            productId: 'pid-1',
            productKey: 'key-1',
            method: 'sha256',
            ttlSeconds: 1800,
            thingModel: uploaded,
            devices: [
              { id: 'dev-1', deviceName: 'device-one', selected: true },
              { id: 'dev-2', deviceName: 'device-two', selected: false },
            ],
          },
          {
            id: 'prod-2',
            name: '',
            productId: 'pid-2',
            devices: [{ id: 'dev-3', deviceName: '' }],
          },
        ],
      }),
      normalizeSystem({
        id: 'sys-2',
        name: '',
        baseUrl: '/api',
        viaProxy: true,
        products: [
          {
            id: 'prod-3',
            name: '',
            devices: [{ id: 'dev-4', deviceName: 'device-four', selected: false }],
          },
        ],
      }, 1),
    ]

    const targets = collectTargets(systems)
    assert.equal(targets.length, 4)
    assert.deepEqual(
      targets.map((target) => target.id),
      ['dev-1', 'dev-2', 'dev-3', 'dev-4'],
    )

    const first = targets[0]
    assert.deepEqual(createTargetConfig(systems[0], systems[0].products[0], systems[0].products[0].devices[0]), first)
    assert.equal(first.id, 'dev-1')
    assert.equal(first.deviceId, 'dev-1')
    assert.equal(first.systemId, 'sys-1')
    assert.equal(first.productRowId, 'prod-1')
    assert.equal(first.name, 'device-one')
    assert.equal(first.deviceName, 'device-one')
    assert.equal(first.systemName, '一号系统')
    assert.equal(first.productName, '产品一')
    assert.equal(first.label, '一号系统 / 产品一 / device-one')
    assert.equal(first.productContext, '一号系统 / 产品一')
    assert.equal(first.baseUrl, 'https://one.example.com:1667')
    assert.equal(first.viaProxy, false)
    assert.equal(first.productId, 'pid-1')
    assert.equal(first.productKey, 'key-1')
    assert.equal(first.method, 'sha256')
    assert.equal(first.ttlSeconds, 1800)
    assert.deepEqual(first.thingModel, uploaded)
    assert.equal(first.propertySelected, true)

    const fallbackNames = targets[2]
    assert.equal(fallbackNames.name, '未命名设备')
    assert.equal(fallbackNames.label, '一号系统 / 产品 2 / 未命名设备')
    assert.equal(fallbackNames.productName, '产品 2')
    assert.equal(fallbackNames.productContext, '一号系统 / 产品 2')
    assert.equal(fallbackNames.propertySelected, true)

    const unnamedSystem = targets[3]
    assert.equal(unnamedSystem.systemName, '系统 2')
    assert.equal(unnamedSystem.productName, '产品 1')
    assert.equal(unnamedSystem.label, '系统 2 / 产品 1 / device-four')
    assert.equal(unnamedSystem.propertySelected, false)
    assert.equal(unnamedSystem.thingModel, null)

    assert.deepEqual(getHierarchyStats(systems), {
      systemCount: 2,
      productCount: 3,
      deviceCount: 4,
      selectedPropertyCount: 2,
      selectedEventCount: 2,
    })
    assert.deepEqual(getHierarchyStats(null), {
      systemCount: 0,
      productCount: 0,
      deviceCount: 0,
      selectedPropertyCount: 0,
      selectedEventCount: 0,
    })
  })

  it('保存失败时返回 false 而不是抛出异常', () => {
    const broken = {
      setItem() {
        throw new Error('quota exceeded')
      },
    }
    assert.equal(savePlatformState({ systems: [] }, broken), false)
    assert.equal(savePlatformState({ systems: [] }, null), false)
  })

  it('getPlatformHost 展示主机与路径前缀', () => {
    assert.equal(getPlatformHost(''), '未填写地址')
    assert.equal(getPlatformHost('  '), '未填写地址')
    assert.equal(getPlatformHost('https://wlw.csyyjt.cn:1667'), 'wlw.csyyjt.cn:1667')
    assert.equal(getPlatformHost('http://192.168.1.10:8080/onenet/'), '192.168.1.10:8080/onenet')
    assert.equal(getPlatformHost('/api'), '/api')
    assert.equal(getPlatformHost('not a url'), 'not a url')
  })
})
