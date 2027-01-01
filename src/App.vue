<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { runLimited } from './api/dispatchPool.js'
import { sendThingReport, shouldUseProxy } from './api/onenet.js'
import { generateToken } from './api/token.js'
import { fetchStoredState, saveStoredState } from './api/storage.js'
import {
  DEFAULT_CONCURRENCY,
  DISPATCH_DETAIL_LIMIT,
  DISPATCH_MAX_RETRIES,
  DISPATCH_RETRY_DELAY_MS,
  THING_MODEL_VERSION,
} from './config.js'
import {
  createDevice,
  createProduct,
  createSystem,
  createTargetConfig,
  getHierarchyStats,
  loadPlatformState,
  restorePlatformState,
  savePlatformState,
  serializePlatformState,
} from './platforms.js'
import { getEffectiveThingModel, getModelSignature } from './thingModel.js'
import ConfigPanel from './components/ConfigPanel.vue'
import BatchPanel from './components/BatchPanel.vue'
import EventPanel from './components/EventPanel.vue'
import HierarchyPanel from './components/HierarchyPanel.vue'
import PropertyPanel from './components/PropertyPanel.vue'
import ResponsePanel from './components/ResponsePanel.vue'
import TargetSelector from './components/TargetSelector.vue'
import TokenPanel from './components/TokenPanel.vue'

const persisted = loadPlatformState()
const systems = reactive(persisted.systems)
const activeSystemId = ref(persisted.activeSystemId)
const activeProductRowId = ref(persisted.activeProductId)
const activeDeviceId = ref(persisted.activeDeviceId)
const activeTab = ref('property')

const activeSystem = computed(
  () => systems.find((item) => item.id === activeSystemId.value) || systems[0] || null,
)
const activeProducts = computed(() => activeSystem.value?.products || [])
const activeProduct = computed(
  () =>
    activeProducts.value.find((item) => item.id === activeProductRowId.value) ||
    activeProducts.value[0] ||
    null,
)
const activeDevices = computed(() => activeProduct.value?.devices || [])
const activeDevice = computed(
  () =>
    activeDevices.value.find((item) => item.id === activeDeviceId.value) ||
    activeDevices.value[0] ||
    null,
)
const activeTarget = computed(() =>
  activeSystem.value && activeProduct.value && activeDevice.value
    ? createTargetConfig(activeSystem.value, activeProduct.value, activeDevice.value)
    : null,
)
const hierarchyStats = computed(() => getHierarchyStats(systems))
const activeModel = computed(() => getEffectiveThingModel(activeProduct.value))
const activeSelectedCount = computed(() =>
  activeTab.value === 'event'
    ? hierarchyStats.value.selectedEventCount
    : hierarchyStats.value.selectedPropertyCount,
)
const incompatibleTargets = computed(() => {
  const signature = getModelSignature(activeModel.value)
  const names = []
  const seen = new Set()
  let scannedProducts = 0
  outer: for (const system of systems) {
    for (const product of system.products || []) {
      scannedProducts += 1
      if (scannedProducts > 5000 || names.length >= 20) break outer
      if (getModelSignature(getEffectiveThingModel(product)) === signature) continue
      if (seen.has(product.id)) continue
      const hasSelected = (product.devices || []).some((device) =>
        activeTab.value === 'event'
          ? device.eventSelected !== false
          : device.propertySelected !== false,
      )
      if (!hasSelected) continue
      seen.add(product.id)
      names.push(
        `${system.name || '未命名系统'} / ${product.name || product.productId || '未命名产品'}`,
      )
    }
  }
  return names
})
const incompatibleTargetNames = computed(() => incompatibleTargets.value.join('、'))

const storage = reactive({
  mode: 'loading',
  saving: false,
  savedAt: null,
  message: '',
})
let storeLoaded = false
let fileStoreEnabled = true
let saveTimer = null
let saveSeq = 0

const storageLabel = computed(() => {
  if (storage.mode === 'loading') return '正在读取本机配置文件 data/platforms.json…'
  if (storage.mode === 'file') {
    if (storage.saving) return '正在保存到本机文件 data/platforms.json…'
    const time = storage.savedAt
      ? storage.savedAt.toLocaleTimeString('zh-CN', { hour12: false })
      : '—'
    return `已保存到本机文件 data/platforms.json · ${time}`
  }
  return storage.message || '浏览器本地缓存（未连接本机文件存储）'
})

function buildStatePayload() {
  return serializePlatformState({
    systems,
    activeSystemId: activeSystemId.value,
    activeProductId: activeProductRowId.value,
    activeDeviceId: activeDeviceId.value,
  })
}

function saveToLocalCache() {
  savePlatformState({
    systems,
    activeSystemId: activeSystemId.value,
    activeProductId: activeProductRowId.value,
    activeDeviceId: activeDeviceId.value,
  })
}

async function flushSave() {
  clearTimeout(saveTimer)
  saveTimer = null
  const payload = buildStatePayload()

  if (!fileStoreEnabled) {
    saveToLocalCache()
    storage.mode = 'local'
    storage.savedAt = new Date()
    return
  }

  const seq = ++saveSeq
  storage.saving = true
  try {
    await saveStoredState(payload)
    if (seq !== saveSeq) return
    storage.mode = 'file'
    storage.savedAt = new Date()
    storage.message = ''
  } catch (error) {
    if (seq !== saveSeq) return
    fileStoreEnabled = false
    saveToLocalCache()
    storage.mode = 'local'
    storage.savedAt = new Date()
    storage.message = `${error?.message || '写入配置文件失败'}，已改为浏览器本地缓存`
  } finally {
    if (seq === saveSeq) storage.saving = false
  }
}

async function loadStoredState() {
  try {
    const parsed = await fetchStoredState()
    const restored = parsed ? restorePlatformState(parsed) : null
    storeLoaded = true
    if (restored) {
      systems.splice(0, systems.length, ...restored.systems)
      activeSystemId.value = restored.activeSystemId
      activeProductRowId.value = restored.activeProductId
      activeDeviceId.value = restored.activeDeviceId
      storage.mode = 'file'
      storage.message = ''
      return
    }
    storage.mode = 'file'
    await flushSave()
  } catch (error) {
    storeLoaded = true
    fileStoreEnabled = false
    storage.mode = 'local'
    storage.message = `${error?.message || '未连接本机文件存储'}，当前仅保存在浏览器本地缓存`
  }
}

watch(
  () => ({
    activeSystemId: activeSystemId.value,
    activeProductId: activeProductRowId.value,
    activeDeviceId: activeDeviceId.value,
    systems,
  }),
  () => {
    if (!storeLoaded) return
    clearTimeout(saveTimer)
    const delay = hierarchyStats.value.deviceCount > 50000 ? 5000 : 400
    saveTimer = setTimeout(flushSave, delay)
  },
  { deep: true },
)

function syncActiveProduct(system) {
  if (!system) return
  const product =
    system.products.find((item) => item.id === activeProductRowId.value) || system.products[0]
  if (!product) return
  activeProductRowId.value = product.id
  const device =
    product.devices.find((item) => item.id === activeDeviceId.value) || product.devices[0]
  activeDeviceId.value = device?.id || ''
}

function selectSystem(id) {
  const system = systems.find((item) => item.id === id)
  if (!system) return
  activeSystemId.value = system.id
  syncActiveProduct(system)
}

function selectProduct(id) {
  const product = activeSystem.value?.products.find((item) => item.id === id)
  if (!product) return
  activeProductRowId.value = product.id
  const device =
    product.devices.find((item) => item.id === activeDeviceId.value) || product.devices[0]
  activeDeviceId.value = device?.id || ''
}

function selectDevice(id) {
  const device = activeProduct.value?.devices.find((item) => item.id === id)
  if (!device) return
  activeDeviceId.value = device.id
}

function addSystem() {
  const created = createSystem({ name: `系统 ${systems.length + 1}` })
  systems.push(created)
  activeSystemId.value = created.id
  activeProductRowId.value = created.products[0].id
  activeDeviceId.value = created.products[0].devices[0].id
}

function removeSystem(id) {
  if (systems.length <= 1) return
  const index = systems.findIndex((item) => item.id === id)
  if (index < 0) return
  systems.splice(index, 1)
  if (activeSystemId.value === id || !systems.some((item) => item.id === activeSystemId.value)) {
    const next = systems[Math.min(index, systems.length - 1)]
    activeSystemId.value = next.id
    syncActiveProduct(next)
  }
}

function addProduct() {
  const system = activeSystem.value
  if (!system) return
  const created = createProduct({ name: `产品 ${system.products.length + 1}` })
  system.products.push(created)
  activeProductRowId.value = created.id
  activeDeviceId.value = created.devices[0].id
}

function removeProduct(id) {
  const system = activeSystem.value
  if (!system || system.products.length <= 1) return
  const index = system.products.findIndex((item) => item.id === id)
  if (index < 0) return
  system.products.splice(index, 1)
  if (activeProductRowId.value === id || !system.products.some((item) => item.id === activeProductRowId.value)) {
    const next = system.products[Math.min(index, system.products.length - 1)]
    activeProductRowId.value = next.id
    activeDeviceId.value = next.devices[0].id
  }
}

function selectHierarchyNode(node) {
  const system = systems.find((item) => item.id === node?.systemId)
  if (!system) return
  activeSystemId.value = system.id
  const product = node.productId
    ? system.products.find((item) => item.id === node.productId)
    : null
  if (!product) {
    syncActiveProduct(system)
    return
  }
  activeProductRowId.value = product.id
  if (node.deviceId) {
    const device = product.devices.find((item) => item.id === node.deviceId)
    if (device) {
      activeDeviceId.value = device.id
      return
    }
  }
  const device =
    product.devices.find((item) => item.id === activeDeviceId.value) || product.devices[0]
  activeDeviceId.value = device?.id || ''
}

function addDevice() {
  const product = activeProduct.value
  if (!product) return
  const created = createDevice()
  product.devices.push(created)
  activeDeviceId.value = created.id
}

function removeDevice(id) {
  const product = activeProduct.value
  if (!product || product.devices.length <= 1) return
  const index = product.devices.findIndex((item) => item.id === id)
  if (index < 0) return
  product.devices.splice(index, 1)
  if (activeDeviceId.value === id || !product.devices.some((item) => item.id === activeDeviceId.value)) {
    activeDeviceId.value = product.devices[Math.min(index, product.devices.length - 1)].id
  }
}

function importDevices(payload) {
  const product =
    activeSystem.value?.products.find((item) => item.id === payload?.productId) || activeProduct.value
  const names = Array.isArray(payload?.deviceNames) ? payload.deviceNames : []
  if (!product || !names.length) return

  const existingByName = new Map(
    product.devices.map((device) => [String(device.deviceName ?? '').trim(), device]),
  )
  const seen = new Set()
  const nextDevices = []
  for (const rawName of names) {
    const deviceName = String(rawName ?? '').trim()
    if (!deviceName || seen.has(deviceName)) continue
    seen.add(deviceName)
    nextDevices.push(existingByName.get(deviceName) || createDevice({ deviceName }))
  }
  if (!nextDevices.length) return

  product.devices.splice(0, product.devices.length, ...nextDevices)
  if (activeProduct.value?.id === product.id) {
    activeDeviceId.value = nextDevices[0].id
  }
}

function selectedCountOfKind(kind) {
  return kind === 'event'
    ? hierarchyStats.value.selectedEventCount
    : hierarchyStats.value.selectedPropertyCount
}

const tokenState = reactive({
  info: null,
  error: '',
  loading: false,
})

let tokenRequestId = 0
let tokenTimer = null
let lastTokenDeviceId = persisted.activeDeviceId

async function refreshToken() {
  const target = activeTarget.value
  if (!target) return
  const requestId = ++tokenRequestId
  tokenState.loading = true
  try {
    const info = await generateToken({
      productId: target.productId,
      deviceName: target.deviceName,
      productKey: target.productKey,
      method: target.method,
      ttlSeconds: Number(target.ttlSeconds),
    })
    if (requestId !== tokenRequestId) return
    tokenState.info = info
    tokenState.error = ''
  } catch (error) {
    if (requestId !== tokenRequestId) return
    tokenState.info = null
    tokenState.error = error?.message || '生成 Token 失败'
  } finally {
    if (requestId === tokenRequestId) tokenState.loading = false
  }
}

watch(
  () => {
    const target = activeTarget.value
    if (!target) return [null, '', '', '', '', '']
    return [
      target.id,
      target.productId,
      target.deviceName,
      target.productKey,
      target.method,
      target.ttlSeconds,
    ]
  },
  (next) => {
    if (next[0] !== lastTokenDeviceId) {
      lastTokenDeviceId = next[0]
      clearTimeout(tokenTimer)
      tokenState.info = null
      tokenState.error = ''
      refreshToken()
      return
    }
    clearTimeout(tokenTimer)
    tokenTimer = setTimeout(refreshToken, 180)
  },
)

onMounted(() => {
  refreshToken()
  loadStoredState()
})
onBeforeUnmount(() => clearTimeout(tokenTimer))

const lastResult = ref(null)
const sending = ref(false)
const sendingCount = ref(0)
const dispatchProgress = reactive({ done: 0, total: 0 })
const concurrency = ref(DEFAULT_CONCURRENCY)
const activeDispatch = { kind: '', trigger: '', controller: null }

function kindLabelOf(kind) {
  return kind === 'event' ? '设备事件上报' : '设备属性上报'
}

async function sendToTarget(target, kind, payload) {
  const baseUrl = target.baseUrl
  try {
    return await sendThingReport({
      baseUrl,
      productId: target.productId,
      deviceName: target.deviceName,
      productKey: target.productKey,
      method: target.method,
      ttlSeconds: Number(target.ttlSeconds),
      kind,
      payload,
      proxy: shouldUseProxy(baseUrl, {
        viaProxy: target.viaProxy,
        pageOrigin: window.location.origin,
      }),
    })
  } catch (error) {
    return {
      ok: false,
      kind,
      kindLabel: kindLabelOf(kind),
      at: new Date(),
      httpStatus: null,
      errno: null,
      rawError: null,
      errorLabel: '请求未发送',
      hint: '',
      failure: {
        code: 'CLIENT_ERROR',
        message: error?.message || '请求构造失败',
      },
      data: null,
      rawText: '',
      durationMs: 0,
      request: null,
    }
  }
}

function* iterateSelectedTargets(kind) {
  for (const system of systems) {
    for (const product of system.products || []) {
      for (const device of product.devices || []) {
        const selected =
          kind === 'event' ? device.eventSelected !== false : device.propertySelected !== false
        if (selected) yield createTargetConfig(system, product, device)
      }
    }
  }
}

function shouldRetryResult(result) {
  const failure = result?.failure
  if (!failure) return false
  if (failure.code === 'NETWORK_ERROR' || failure.code === 'TIMEOUT') return true
  const status = Number(result?.httpStatus)
  return status === 429 || status >= 500
}

function abortDispatch() {
  activeDispatch.controller?.abort()
}

async function dispatchReport({ kind, payload, trigger = 'manual' }) {
  if (sending.value) return false
  const total = selectedCountOfKind(kind)
  if (!total) return false

  const controller = new AbortController()
  sending.value = true
  sendingCount.value = total
  dispatchProgress.done = 0
  dispatchProgress.total = total
  activeDispatch.kind = kind
  activeDispatch.trigger = trigger
  activeDispatch.controller = controller

  const startedAt = Date.now()
  const failures = []
  const samples = []
  try {
    const summary = await runLimited(
      () => iterateSelectedTargets(kind),
      async (target) => ({
        platformId: target.id,
        targetId: target.id,
        platformName: target.name,
        deviceName: target.deviceName,
        systemId: target.systemId,
        systemName: target.systemName,
        productRowId: target.productRowId,
        productName: target.productName,
        productId: target.productId,
        baseUrl: target.baseUrl,
        result: await sendToTarget(target, kind, payload),
      }),
      {
        concurrency: concurrency.value,
        signal: controller.signal,
        maxRetries: DISPATCH_MAX_RETRIES,
        retryDelayMs: DISPATCH_RETRY_DELAY_MS,
        shouldRetry: (entry) => shouldRetryResult(entry.result),
        onSettled: (entry) => {
          dispatchProgress.done += 1
          if (!entry.result.ok) {
            if (failures.length < DISPATCH_DETAIL_LIMIT) failures.push(entry)
          } else if (samples.length < DISPATCH_DETAIL_LIMIT) {
            samples.push(entry)
          }
        },
      },
    )

    const items = [...failures, ...samples]
    lastResult.value = {
      kind,
      kindLabel: kindLabelOf(kind),
      at: new Date(),
      durationMs: Math.max(0, Date.now() - startedAt),
      trigger,
      total,
      okCount: summary.okCount,
      failCount: summary.failCount,
      aborted: summary.aborted,
      items,
      truncated: total > items.length,
    }
    return true
  } finally {
    sending.value = false
    activeDispatch.kind = ''
    activeDispatch.trigger = ''
    activeDispatch.controller = null
  }
}

function handleSend({ kind, payload }) {
  return dispatchReport({ kind, payload, trigger: 'manual' })
}

const propertyPanelRef = ref(null)
const eventPanelRef = ref(null)

function buildBatchPayload() {
  const kind = activeTab.value
  const panel = kind === 'event' ? eventPanelRef.value : propertyPanelRef.value
  if (!panel || typeof panel.buildPayload !== 'function') {
    return { payload: null, error: '表单尚未就绪' }
  }
  const built =
    kind === 'event' ? panel.buildPayload() : panel.buildPayload({ now: new Date() })
  return {
    payload: built?.payload || null,
    error: built?.error || '',
    eventIdentifier: kind === 'event' ? eventPanelRef.value?.getEventIdentifier?.() || '' : '',
  }
}

function createScheduleState() {
  return {
    running: false,
    intervalSec: 10,
    nextAt: null,
    startedAt: null,
    executedCount: 0,
    skippedCount: 0,
    lastRunAt: null,
    lastSkipReason: '',
  }
}

const schedules = reactive({
  property: createScheduleState(),
  event: createScheduleState(),
})
const nowMs = ref(Date.now())
let scheduleTimer = null

function stopTickerIfIdle() {
  if (!schedules.property.running && !schedules.event.running && scheduleTimer) {
    clearInterval(scheduleTimer)
    scheduleTimer = null
  }
}

function startTicker() {
  if (scheduleTimer) return
  scheduleTimer = setInterval(() => {
    scheduleTimerTick(Date.now())
  }, 250)
}

function scheduleTimerTick(now) {
  nowMs.value = now
  runScheduleTick('property', now)
  runScheduleTick('event', now)
  stopTickerIfIdle()
}

function runScheduleTick(kind, now) {
  const schedule = schedules[kind]
  if (!schedule.running || !schedule.nextAt || now < schedule.nextAt) return

  schedule.nextAt = now + schedule.intervalSec * 1000

  if (sending.value) {
    schedule.skippedCount += 1
    schedule.lastSkipReason = '上一轮上报尚未结束'
    return
  }
  if (!selectedCountOfKind(kind)) {
    schedule.skippedCount += 1
    schedule.lastSkipReason = kind === 'event' ? '未选择事件上报目标设备' : '未选择属性上报目标设备'
    return
  }

  const panel = kind === 'property' ? propertyPanelRef.value : eventPanelRef.value
  let built = { payload: null, error: '表单尚未就绪' }
  if (panel && typeof panel.buildPayload === 'function') {
    built =
      kind === 'property'
        ? panel.buildPayload({ now: new Date(now), regenerateRandom: true })
        : panel.buildPayload({ regenerateRandom: true })
  }
  if (!built.payload) {
    schedule.skippedCount += 1
    schedule.lastSkipReason = built.error || '表单参数未通过校验'
    return
  }

  schedule.lastSkipReason = ''
  schedule.executedCount += 1
  schedule.lastRunAt = Date.now()
  dispatchReport({ kind, payload: built.payload, trigger: 'schedule' }).then((dispatched) => {
    if (dispatched) return
    schedule.executedCount = Math.max(0, schedule.executedCount - 1)
    schedule.skippedCount += 1
    schedule.lastSkipReason = '上一轮上报尚未结束'
  })
}

function startSchedule(kind, payload) {
  const schedule = schedules[kind]
  if (!schedule || schedule.running) return
  const intervalSeconds = Number(payload?.intervalSeconds)
  if (!Number.isFinite(intervalSeconds) || intervalSeconds < 1 || intervalSeconds > 86400) return

  schedule.running = true
  schedule.intervalSec = Math.floor(intervalSeconds)
  schedule.nextAt = Date.now()
  schedule.startedAt = new Date()
  schedule.executedCount = 0
  schedule.skippedCount = 0
  schedule.lastRunAt = null
  schedule.lastSkipReason = ''

  nowMs.value = Date.now()
  startTicker()
  runScheduleTick(kind, nowMs.value)
}

function stopSchedule(kind) {
  const schedule = schedules[kind]
  if (!schedule) return
  schedule.running = false
  schedule.nextAt = null
  schedule.lastSkipReason = ''
  if (sending.value && activeDispatch.kind === kind && activeDispatch.trigger === 'schedule') {
    abortDispatch()
  }
  stopTickerIfIdle()
}

watch(
  () => [hierarchyStats.value.selectedPropertyCount, hierarchyStats.value.selectedEventCount],
  ([propertyCount, eventCount]) => {
    if (propertyCount === 0) stopSchedule('property')
    if (eventCount === 0) stopSchedule('event')
  },
)

onBeforeUnmount(() => {
  if (scheduleTimer) {
    clearInterval(scheduleTimer)
    scheduleTimer = null
  }
  abortDispatch()
  if (saveTimer) flushSave()
})

function onTabKeydown(event) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  event.preventDefault()
  activeTab.value = activeTab.value === 'property' ? 'event' : 'property'
  requestAnimationFrame(() => {
    document.getElementById(`tab-${activeTab.value}`)?.focus()
  })
}
</script>

<template>
  <div class="page">
    <header class="topbar">
      <div class="topbar-inner">
        <div class="brand">
          <div class="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32">
              <circle cx="16" cy="10.5" r="4" fill="none" stroke="currentColor" stroke-width="1.8" />
              <path d="M16 14.5v3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <path d="M5.5 23.5c3.2-5.4 6.8-5.4 10.5 0s7.3 5.4 10.5 0" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
              <path d="M8 28c2.5-3.4 5.3-3.4 8 0s5.5 3.4 8 0" fill="none" stroke="currentColor" stroke-opacity=".55" stroke-width="1.6" stroke-linecap="round" />
            </svg>
          </div>
          <div>
            <p class="eyebrow">ONENET · HTTP 接入</p>
            <h1>设备数据上报控制台</h1>
          </div>
        </div>

        <div class="topbar-meta">
          <span class="env-pill"><span class="pulse-dot"></span>多系统 · 多产品 · 多设备</span>
          <code class="target-url">{{ hierarchyStats.systemCount }} 个系统 · {{ hierarchyStats.productCount }} 个产品 · {{ hierarchyStats.deviceCount }} 台设备 · 属性目标 {{ hierarchyStats.selectedPropertyCount }} 台 · 事件目标 {{ hierarchyStats.selectedEventCount }} 台</code>
        </div>
      </div>
    </header>

    <main class="workspace">
      <aside class="sidebar" aria-label="接入系统、产品与设备配置">
        <ConfigPanel
          v-if="activeSystem && activeProduct && activeDevice"
          :systems="systems"
          :active-system="activeSystem"
          :active-product="activeProduct"
          :active-device="activeDevice"
          @select-system="selectSystem"
          @add-system="addSystem"
          @remove-system="removeSystem"
          @select-product="selectProduct"
          @add-product="addProduct"
          @remove-product="removeProduct"
          @select-device="selectDevice"
          @add-device="addDevice"
          @remove-device="removeDevice"
          @import-devices="importDevices"
        />
        <TokenPanel
          v-if="activeTarget"
          :platform-name="activeTarget.label"
          :token-info="tokenState.info"
          :error="tokenState.error"
          :loading="tokenState.loading"
          @refresh="refreshToken"
        />
      </aside>

      <aside class="hierarchy-column" aria-label="系统、产品与设备总览">
        <HierarchyPanel
          :systems="systems"
          :active-system="activeSystem"
          :active-product="activeProduct"
          :active-device="activeDevice"
          @select-node="selectHierarchyNode"
        />
      </aside>

      <section class="content">
        <section class="panel report-card">
          <div class="report-tabs-head">
            <div class="tabs" role="tablist" aria-label="上报类型">
              <button
                id="tab-property"
                type="button"
                role="tab"
                class="tab"
                :class="{ 'is-active': activeTab === 'property' }"
                :aria-selected="activeTab === 'property'"
                aria-controls="panel-property"
                :tabindex="activeTab === 'property' ? 0 : -1"
                @click="activeTab = 'property'"
                @keydown="onTabKeydown"
              >
                <svg viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M3 13.5V9M7 13.5V4.5M11 13.5V7.5M15 13.5V3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
                </svg>
                设备属性上报
                <span v-if="schedules.property.running" class="tab-live">
                  <span class="tab-live-dot" aria-hidden="true"></span>定时
                </span>
              </button>
              <button
                id="tab-event"
                type="button"
                role="tab"
                class="tab"
                :class="{ 'is-active': activeTab === 'event' }"
                :aria-selected="activeTab === 'event'"
                aria-controls="panel-event"
                :tabindex="activeTab === 'event' ? 0 : -1"
                @click="activeTab = 'event'"
                @keydown="onTabKeydown"
              >
                <svg viewBox="0 0 18 18" aria-hidden="true">
                  <path d="M9 2.6 15 5v4.1c0 3.1-2.2 5.2-6 6.3-3.8-1.1-6-3.2-6-6.3V5l6-2.4Z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" />
                  <path d="M9 6.2v3.2M9 11.6v.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
                </svg>
                设备事件上报
                <span v-if="schedules.event.running" class="tab-live">
                  <span class="tab-live-dot" aria-hidden="true"></span>定时
                </span>
              </button>
            </div>
            <span class="report-meta">
              物模型版本 <code>{{ THING_MODEL_VERSION }}</code> · Topic 前缀 <code>$sys</code>
            </span>
          </div>

          <TargetSelector
            :systems="systems"
            :kind="activeTab"
            :active-device-id="activeDevice?.id || ''"
            :active-product-id="activeProduct?.id || ''"
            :device-count="hierarchyStats.deviceCount"
            :selected-count="activeSelectedCount"
            :sending="sending"
            :incompatible-names="incompatibleTargetNames"
          />

          <PropertyPanel
            id="panel-property"
            ref="propertyPanelRef"
            v-show="activeTab === 'property'"
            role="tabpanel"
            aria-labelledby="tab-property"
            :model="activeModel"
            :config="activeTarget"
            :sending="sending"
            :target-count="hierarchyStats.selectedPropertyCount"
            :schedule="schedules.property"
            :now-ms="nowMs"
            @send="handleSend"
            @start-schedule="startSchedule('property', $event)"
            @stop-schedule="stopSchedule('property')"
          />
          <EventPanel
            id="panel-event"
            ref="eventPanelRef"
            v-show="activeTab === 'event'"
            role="tabpanel"
            aria-labelledby="tab-event"
            :model="activeModel"
            :config="activeTarget"
            :sending="sending"
            :target-count="hierarchyStats.selectedEventCount"
            :schedule="schedules.event"
            :now-ms="nowMs"
            @send="handleSend"
            @start-schedule="startSchedule('event', $event)"
            @stop-schedule="stopSchedule('event')"
          />
        </section>

        <BatchPanel
          :system-id="activeSystem?.id || ''"
          :system-name="activeSystem?.name || ''"
          :product-row-id="activeProduct?.id || ''"
          :product-name="activeProduct?.name || activeProduct?.productId || ''"
          :devices="activeDevices"
          :kind="activeTab"
          :build-payload="buildBatchPayload"
        />

        <ResponsePanel
          :result="lastResult"
          :loading="sending"
          :loading-count="sendingCount"
          :progress="dispatchProgress"
          :concurrency="concurrency"
          @abort="abortDispatch"
          @update:concurrency="concurrency = $event"
        />
      </section>
    </main>

    <footer class="app-footer">
      <span class="storage-status" :class="`is-${storage.mode}`">
        <span class="storage-dot" aria-hidden="true"></span>
        {{ storageLabel }}
      </span>
      <span>手动发送在浏览器本地签名；服务端批量上报由本机服务签名，产品 Key 都不会随请求发送。</span>
      <span>多系统 · 多产品 · 多设备独立推送 · Token 版本 2018-10-31 · 物模型版本 {{ THING_MODEL_VERSION }}</span>
    </footer>
  </div>
</template>

<style scoped>
.page {
  display: flex;
  flex-direction: column;
  min-height: 100vh;
}

.topbar {
  position: relative;
  overflow: hidden;
  padding: 24px;
  background:
    radial-gradient(circle at 86% 10%, rgba(56, 189, 248, 0.26), transparent 34%),
    radial-gradient(circle at 8% 100%, rgba(37, 99, 235, 0.35), transparent 40%),
    linear-gradient(118deg, #071a33 0%, #0c2a52 54%, #113f72 100%);
  color: #fff;
}

.topbar::after {
  content: '';
  position: absolute;
  inset: 0;
  background-image: radial-gradient(rgba(255, 255, 255, 0.12) 1px, transparent 1px);
  background-size: 22px 22px;
  mask-image: linear-gradient(90deg, transparent, rgba(0, 0, 0, 0.55));
  pointer-events: none;
}

.topbar-inner {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px 24px;
  flex-wrap: wrap;
  max-width: 1520px;
  margin: 0 auto;
}

.brand {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.brand-mark {
  display: grid;
  place-items: center;
  flex: none;
  width: 48px;
  height: 48px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.1);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);
  color: #8bdcff;
}

.brand-mark svg {
  width: 30px;
  height: 30px;
}

.eyebrow {
  margin: 0 0 2px;
  color: #9ec9f3;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
}

.brand h1 {
  margin: 0;
  color: #fff;
  font-size: 22px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.01em;
}

.topbar-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px;
}

.env-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border: 1px solid rgba(125, 211, 252, 0.32);
  border-radius: 999px;
  background: rgba(8, 47, 73, 0.45);
  color: #bae6fd;
  font-size: 12px;
  font-weight: 600;
}

.pulse-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #34d399;
  box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.18);
}

.target-url {
  padding: 5px 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 8px;
  background: rgba(4, 20, 42, 0.36);
  color: #dbeafe;
  font-family: var(--mono);
  font-size: 12px;
}

.workspace {
  display: grid;
  grid-template-columns: minmax(300px, 340px) minmax(250px, 300px) minmax(0, 1fr);
  gap: 20px;
  align-items: start;
  width: 100%;
  max-width: 1520px;
  margin: 24px auto 0;
  padding: 0 24px;
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.hierarchy-column {
  min-width: 0;
}

.content {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
  container-type: inline-size;
}

.report-card {
  overflow: hidden;
}

.report-tabs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  flex-wrap: wrap;
  padding: 0 24px;
  border-bottom: 1px solid var(--line);
  background: #fbfcfe;
}

.tabs {
  display: flex;
  gap: 4px;
}

.tab {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-bottom: -1px;
  padding: 15px 12px 13px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--ink-faint);
  font-size: 14px;
  font-weight: 600;
  transition: color 0.15s ease;
}

.tab svg {
  width: 17px;
  height: 17px;
}

.tab:hover {
  color: var(--ink-soft);
}

.tab.is-active {
  border-bottom-color: var(--brand);
  color: var(--brand-dark);
}

.tab-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border: 1px solid #b9e2cf;
  border-radius: 999px;
  background: var(--ok-soft);
  color: var(--ok);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.6;
}

.tab-live-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  animation: tab-live-pulse 1.4s ease-in-out infinite;
}

@keyframes tab-live-pulse {
  50% {
    opacity: 0.35;
  }
}

.report-meta {
  color: var(--ink-faint);
  font-size: 12px;
}

.report-meta code {
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-size: 11px;
  font-weight: 600;
}

.app-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 20px;
  flex-wrap: wrap;
  width: 100%;
  max-width: 1520px;
  margin: 22px auto 0;
  padding: 0 24px 28px;
  color: var(--ink-faint);
  font-size: 12px;
  line-height: 1.55;
}

.storage-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 9px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-soft);
  font-size: 11.5px;
  line-height: 1.5;
}

.storage-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}

.storage-status.is-file {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.storage-status.is-local {
  border-color: #f0d7ad;
  background: var(--warn-soft);
  color: var(--warn);
}

@media (max-width: 1180px) {
  .workspace {
    grid-template-columns: minmax(0, 1fr);
    gap: 20px;
  }

  .sidebar {
    display: grid;
    grid-template-columns: minmax(0, 1.05fr) minmax(0, 0.95fr);
    align-items: start;
  }
}

@media (max-width: 840px) {
  .sidebar {
    display: flex;
  }
}

@media (max-width: 600px) {
  .topbar {
    padding: 20px 16px;
  }

  .brand h1 {
    font-size: 19px;
  }

  .brand-mark {
    width: 42px;
    height: 42px;
    border-radius: 12px;
  }

  .workspace {
    margin-top: 16px;
    padding: 0 14px;
  }

  .report-tabs-head {
    padding: 0 14px;
  }

  .tab {
    padding: 14px 8px 12px;
    font-size: 13.5px;
  }

  .report-meta {
    display: none;
  }

  .app-footer {
    padding: 0 16px 24px;
  }
}
</style>