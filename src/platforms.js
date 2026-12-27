import { DEFAULT_SYSTEM, METHOD_OPTIONS } from './config.js'
import { normalizeUploadedThingModel } from './thingModel.js'

export const STORAGE_KEY = 'onenet-console-platforms-v1'
export const STORAGE_VERSION = 2

const VALID_METHODS = new Set(METHOD_OPTIONS.map((item) => item.value))

function createId(prefix) {
  if (globalThis.crypto?.randomUUID) return `${prefix}-${globalThis.crypto.randomUUID()}`
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function toText(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function normalizeMethod(value) {
  const method = toText(value).toLowerCase()
  return VALID_METHODS.has(method) ? method : 'sha1'
}

function normalizeTtl(value) {
  const ttl = Number(value)
  return Number.isInteger(ttl) && ttl > 0 ? ttl : 3600
}

function ensureUniqueIds(list, prefix, seen = new Set()) {
  for (const item of list) {
    if (seen.has(item.id)) item.id = createId(prefix)
    seen.add(item.id)
  }
}

export function normalizeDevice(raw, index = 0) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const fallback = source.selected !== false
  return {
    id: toText(source.id) || createId('device'),
    deviceName: toText(source.deviceName),
    propertySelected: source.propertySelected === undefined ? fallback : source.propertySelected !== false,
    eventSelected: source.eventSelected === undefined ? fallback : source.eventSelected !== false,
  }
}

export function normalizeProduct(raw, index = 0) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const rawDevices = Array.isArray(source.devices) ? source.devices : []
  const devices = rawDevices.length
    ? rawDevices.map((item, deviceIndex) => normalizeDevice(item, deviceIndex))
    : [normalizeDevice({}, 0)]
  ensureUniqueIds(devices, 'device-')
  return {
    id: toText(source.id) || createId('product'),
    name: toText(source.name) || `产品 ${index + 1}`,
    productId: toText(source.productId),
    productKey: toText(source.productKey),
    method: normalizeMethod(source.method),
    ttlSeconds: normalizeTtl(source.ttlSeconds),
    thingModel: normalizeUploadedThingModel(source.thingModel),
    devices,
  }
}

export function normalizeSystem(raw, index = 0) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const rawProducts = Array.isArray(source.products) ? source.products : []
  const products = rawProducts.length
    ? rawProducts.map((item, productIndex) => normalizeProduct(item, productIndex))
    : [normalizeProduct({}, 0)]
  ensureUniqueIds(products, 'product-')
  return {
    id: toText(source.id) || createId('system'),
    name: toText(source.name) || `系统 ${index + 1}`,
    baseUrl: toText(source.baseUrl),
    viaProxy: source.viaProxy !== false,
    products,
  }
}

function normalizeSystems(rawSystems) {
  const systems = rawSystems.map((item, index) => normalizeSystem(item, index))
  const systemIds = new Set()
  const productIds = new Set()
  const deviceIds = new Set()

  for (const system of systems) {
    if (systemIds.has(system.id)) system.id = createId('system')
    systemIds.add(system.id)
    for (const product of system.products) {
      if (productIds.has(product.id)) product.id = createId('product')
      productIds.add(product.id)
      for (const device of product.devices) {
        if (deviceIds.has(device.id)) device.id = createId('device')
        deviceIds.add(device.id)
      }
    }
  }
  return systems
}

function migrateLegacyPlatform(raw, index) {
  const source = raw && typeof raw === 'object' ? raw : {}
  return {
    id: toText(source.id),
    name: toText(source.name),
    baseUrl: source.baseUrl,
    viaProxy: source.viaProxy,
    products: [
      {
        id: createId('product'),
        name: toText(source.productName) || toText(source.productId) || `产品 ${index + 1}`,
        productId: source.productId,
        productKey: source.productKey,
        method: source.method,
        ttlSeconds: source.ttlSeconds,
        thingModel: source.thingModel,
        devices: [
          {
            id: createId('device'),
            deviceName: source.deviceName,
            selected: source.selected !== false,
          },
        ],
      },
    ],
  }
}

export function createDevice(overrides = {}) {
  return normalizeDevice({
    id: createId('device'),
    deviceName: '',
    propertySelected: true,
    eventSelected: true,
    ...overrides,
  })
}

export function createProduct(overrides = {}) {
  const hasDevices = Array.isArray(overrides.devices) && overrides.devices.length > 0
  return normalizeProduct({
    id: createId('product'),
    name: '新产品',
    productId: '',
    productKey: '',
    method: 'sha1',
    ttlSeconds: 3600,
    ...overrides,
    devices: hasDevices ? overrides.devices : [createDevice()],
  })
}

export function createSystem(overrides = {}) {
  const hasProducts = Array.isArray(overrides.products) && overrides.products.length > 0
  return normalizeSystem({
    id: createId('system'),
    name: '新系统',
    baseUrl: '',
    viaProxy: true,
    ...overrides,
    products: hasProducts ? overrides.products : [createProduct({ name: '默认产品' })],
  })
}

export function createDefaultSystem() {
  return normalizeSystem({
    ...DEFAULT_SYSTEM,
    products: DEFAULT_SYSTEM.products.map((product) => ({
      ...product,
      devices: product.devices.map((device) => ({ ...device })),
    })),
  })
}

function pickActiveSelection(systems, activeSystemId, activeProductId, activeDeviceId) {
  const system = systems.find((item) => item.id === activeSystemId) || systems[0]
  const product = system.products.find((item) => item.id === activeProductId) || system.products[0]
  const device = product.devices.find((item) => item.id === activeDeviceId) || product.devices[0]
  return {
    systems,
    activeSystemId: system.id,
    activeProductId: product.id,
    activeDeviceId: device.id,
  }
}

function defaultState() {
  const system = createDefaultSystem()
  return pickActiveSelection([system], system.id, system.products[0].id, system.products[0].devices[0].id)
}

export function serializePlatformState(state) {
  return {
    version: STORAGE_VERSION,
    activeSystemId: state?.activeSystemId,
    activeProductId: state?.activeProductId,
    activeDeviceId: state?.activeDeviceId,
    systems: Array.isArray(state?.systems)
      ? state.systems.map((system) => ({
          id: system.id,
          name: system.name,
          baseUrl: system.baseUrl,
          viaProxy: system.viaProxy !== false,
          products: (Array.isArray(system.products) ? system.products : []).map((product) => ({
            id: product.id,
            name: product.name,
            productId: product.productId,
            productKey: product.productKey,
            method: product.method,
            ttlSeconds: product.ttlSeconds,
            thingModel: normalizeUploadedThingModel(product.thingModel),
            devices: (Array.isArray(product.devices) ? product.devices : []).map((device) => ({
              id: device.id,
              deviceName: device.deviceName,
              propertySelected: device.propertySelected !== false,
              eventSelected: device.eventSelected !== false,
            })),
          })),
        }))
      : [],
  }
}

export function restorePlatformState(parsed) {
  if (!parsed || typeof parsed !== 'object') return null
  if (Array.isArray(parsed.systems) && parsed.systems.length) {
    const systems = normalizeSystems(parsed.systems)
    return pickActiveSelection(
      systems,
      parsed.activeSystemId,
      parsed.activeProductId,
      parsed.activeDeviceId,
    )
  }
  if (Array.isArray(parsed.platforms) && parsed.platforms.length) {
    const systems = normalizeSystems(parsed.platforms.map(migrateLegacyPlatform))
    return pickActiveSelection(systems, parsed.activePlatformId)
  }
  return null
}

export function loadPlatformState(storage = globalThis.localStorage) {
  if (!storage || typeof storage.getItem !== 'function') return defaultState()
  try {
    const raw = storage.getItem(STORAGE_KEY)
    if (!raw) return defaultState()
    return restorePlatformState(JSON.parse(raw)) || defaultState()
  } catch {
    return defaultState()
  }
}

export function savePlatformState(state, storage = globalThis.localStorage) {
  if (!storage || typeof storage.setItem !== 'function') return false
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(serializePlatformState(state)))
    return true
  } catch {
    return false
  }
}

export function getPlatformHost(baseUrl) {
  const value = toText(baseUrl)
  if (!value) return '未填写地址'
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value)
      const path = url.pathname.replace(/\/+$/, '')
      return `${url.host}${path}`
    } catch {
      return value
    }
  }
  return value
}

export function getSystemLabel(system) {
  return toText(system?.name) || '未命名系统'
}

export function getProductLabel(product) {
  return toText(product?.name) || toText(product?.productId) || '未命名产品'
}

export function getDeviceLabel(device) {
  return toText(device?.deviceName) || '未命名设备'
}

export function getProductContextLabel(system, product) {
  return `${getSystemLabel(system)} / ${getProductLabel(product)}`
}

export function getTargetLabel(system, product, device) {
  return `${getSystemLabel(system)} / ${getProductLabel(product)} / ${getDeviceLabel(device)}`
}

export function createTargetConfig(system, product, device) {
  return {
    id: device.id,
    deviceId: device.id,
    systemId: system.id,
    productRowId: product.id,
    name: getDeviceLabel(device),
    label: getTargetLabel(system, product, device),
    productContext: getProductContextLabel(system, product),
    deviceName: device.deviceName,
    systemName: getSystemLabel(system),
    productName: getProductLabel(product),
    baseUrl: system.baseUrl,
    viaProxy: system.viaProxy !== false,
    productId: product.productId,
    productKey: product.productKey,
    method: product.method,
    ttlSeconds: product.ttlSeconds,
    thingModel: product.thingModel,
    propertySelected: device.propertySelected !== false,
    eventSelected: device.eventSelected !== false,
  }
}

export function collectSelectedTargets(systems, kind = 'property') {
  const targets = []
  for (const system of Array.isArray(systems) ? systems : []) {
    for (const product of Array.isArray(system?.products) ? system.products : []) {
      for (const device of Array.isArray(product?.devices) ? product.devices : []) {
        const selected =
          kind === 'event' ? device.eventSelected !== false : device.propertySelected !== false
        if (selected) targets.push(createTargetConfig(system, product, device))
      }
    }
  }
  return targets
}

export function getHierarchyStats(systems) {
  const stats = {
    systemCount: 0,
    productCount: 0,
    deviceCount: 0,
    selectedPropertyCount: 0,
    selectedEventCount: 0,
  }
  for (const system of Array.isArray(systems) ? systems : []) {
    stats.systemCount += 1
    for (const product of Array.isArray(system?.products) ? system.products : []) {
      stats.productCount += 1
      for (const device of Array.isArray(product?.devices) ? product.devices : []) {
        stats.deviceCount += 1
        if (device.propertySelected !== false) stats.selectedPropertyCount += 1
        if (device.eventSelected !== false) stats.selectedEventCount += 1
      }
    }
  }
  return stats
}
