<script setup>
import { computed, ref, watch } from 'vue'
import { METHOD_OPTIONS } from '../config.js'
import { extractDevicesFromRows } from '../deviceExcel.js'
import { getHierarchyStats, getPlatformHost } from '../platforms.js'
import {
  getEffectiveThingModel,
  getModelStats,
  parseThingModelJson,
} from '../thingModel.js'

const props = defineProps({
  systems: {
    type: Array,
    required: true,
  },
  activeSystem: {
    type: Object,
    required: true,
  },
  activeProduct: {
    type: Object,
    required: true,
  },
  activeDevice: {
    type: Object,
    required: true,
  },
})

const emit = defineEmits([
  'select-system',
  'add-system',
  'remove-system',
  'select-product',
  'add-product',
  'remove-product',
  'select-device',
  'add-device',
  'remove-device',
  'import-devices',
])

const showKey = ref(false)
const modelError = ref('')
const deviceImportError = ref('')
const deviceImportResult = ref('')
const importingDevices = ref(false)
const productQuery = ref('')
const deviceQuery = ref('')
const devicePage = ref(1)

const DEVICE_PAGE_SIZE = 12

const stats = computed(() => getHierarchyStats(props.systems))
const effectiveModel = computed(() => getEffectiveThingModel(props.activeProduct))
const uploadedModel = computed(() => props.activeProduct?.thingModel || null)
const modelStats = computed(() => getModelStats(effectiveModel.value))
const filteredProducts = computed(() => {
  const text = productQuery.value.trim().toLowerCase()
  const products = props.activeSystem?.products || []
  if (!text) return products
  return products.filter((product) =>
    [product.name, product.productId].some((value) =>
      String(value ?? '').toLowerCase().includes(text),
    ),
  )
})
const filteredDevices = computed(() => {
  const devices = props.activeProduct?.devices || []
  const text = deviceQuery.value.trim().toLowerCase()
  if (!text) return devices
  return devices.filter((device) => String(device.deviceName ?? '').toLowerCase().includes(text))
})
const devicePageCount = computed(() =>
  Math.max(1, Math.ceil(filteredDevices.value.length / DEVICE_PAGE_SIZE)),
)
const pagedDevices = computed(() => {
  const page = Math.min(devicePage.value, devicePageCount.value)
  const start = (page - 1) * DEVICE_PAGE_SIZE
  return filteredDevices.value.slice(start, start + DEVICE_PAGE_SIZE)
})

watch(devicePageCount, (count) => {
  if (devicePage.value > count) devicePage.value = count
})

watch(
  () => props.activeDevice?.id,
  (id) => {
    if (!id) return
    const index = filteredDevices.value.findIndex((device) => device.id === id)
    if (index < 0) return
    devicePage.value = Math.floor(index / DEVICE_PAGE_SIZE) + 1
  },
)
const modelPropertyNames = computed(
  () => effectiveModel.value.properties.map((field) => field.identifier).join('、') || '无',
)
const modelEventNames = computed(
  () =>
    effectiveModel.value.events
      .map((event) =>
        event.name && event.name !== event.identifier
          ? `${event.name}（${event.identifier}）`
          : event.identifier,
      )
      .join('、') || '无',
)

watch(
  () => props.activeProduct?.id,
  () => {
    showKey.value = false
    modelError.value = ''
    deviceImportError.value = ''
    deviceImportResult.value = ''
    importingDevices.value = false
    deviceQuery.value = ''
    devicePage.value = 1
  },
)

function deviceSelectedOf(device, kind) {
  return kind === 'event' ? device?.eventSelected !== false : device?.propertySelected !== false
}

function selectedCountIn(product, kind) {
  return (product?.devices || []).filter((device) => deviceSelectedOf(device, kind)).length
}

function selectedCountInSystem(system, kind) {
  return (system?.products || []).reduce((sum, product) => sum + selectedCountIn(product, kind), 0)
}

function targetSummaryOf(device) {
  const property = deviceSelectedOf(device, 'property')
  const event = deviceSelectedOf(device, 'event')
  if (property && event) return '属性 + 事件上报目标'
  if (property) return '仅属性上报目标'
  if (event) return '仅事件上报目标'
  return '未设为上报目标'
}

function deviceNamesOf(product) {
  const devices = product?.devices || []
  if (!devices.length) return '暂无设备'
  const names = devices
    .slice(0, 6)
    .map((device) => String(device.deviceName ?? '').trim() || '未命名设备')
  return devices.length > 6 ? `${names.join('、')} 等 ${devices.length} 台` : names.join('、')
}

function triggerModelUpload() {
  modelError.value = ''
  document.getElementById('cfg-model-file')?.click()
}

async function handleModelFile(event) {
  const input = event.target
  const file = input.files?.[0]
  if (!file) return
  modelError.value = ''
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('物模型文件不能超过 2 MB')
    const text = await file.text()
    props.activeProduct.thingModel = parseThingModelJson(text, file.name)
  } catch (error) {
    modelError.value = error?.message || '物模型文件解析失败'
  } finally {
    input.value = ''
  }
}

function clearModel() {
  props.activeProduct.thingModel = null
  modelError.value = ''
}

function triggerDeviceImport() {
  if (importingDevices.value) return
  deviceImportError.value = ''
  document.getElementById('cfg-device-file')?.click()
}

async function handleDeviceFile(event) {
  const input = event.target
  const file = input.files?.[0]
  if (!file) return
  const productId = props.activeProduct?.id
  deviceImportError.value = ''
  deviceImportResult.value = ''
  importingDevices.value = true
  try {
    if (!/\.xlsx$/i.test(file.name)) {
      throw new Error('仅支持 .xlsx 格式的 Excel 文件，请将表格另存为 .xlsx 后重试')
    }
    if (file.size > 5 * 1024 * 1024) throw new Error('设备 Excel 文件不能超过 5 MB')
    const { readSheet } = await import('read-excel-file/browser')
    let rows
    try {
      rows = await readSheet(file)
    } catch {
      throw new Error('无法解析该 Excel 文件，请确认文件为有效的 .xlsx 表格且未加密')
    }
    const parsed = extractDevicesFromRows(rows)
    if (!productId || props.activeProduct?.id !== productId) return
    emit('import-devices', {
      productId,
      fileName: file.name,
      deviceNames: parsed.deviceNames,
    })
    const notes = [`已从 ${file.name} 导入 ${parsed.deviceNames.length} 台设备`]
    if (parsed.duplicates.length) notes.push(`忽略 ${parsed.duplicates.length} 个重复设备`)
    if (parsed.missingRows.length) notes.push(`跳过 ${parsed.missingRows.length} 行缺少设备名称的数据`)
    deviceImportResult.value = notes.join('，')
  } catch (error) {
    deviceImportError.value = error?.message || '设备 Excel 解析失败'
  } finally {
    importingDevices.value = false
    input.value = ''
  }
}

function initialOf(name) {
  const text = String(name ?? '').trim()
  return text ? text.slice(0, 1).toUpperCase() : '系'
}

function hostOf(baseUrl) {
  return getPlatformHost(baseUrl)
}
</script>

<template>
  <section class="panel config-panel">
    <header class="panel-head">
      <div>
        <h2 class="panel-title">接入配置</h2>
        <p class="panel-subtitle">每个系统下维护多个产品；每个产品自带物模型与设备列表</p>
      </div>
      <span class="mode-chip">{{ stats.systemCount }} 系统 · {{ stats.productCount }} 产品 · {{ stats.deviceCount }} 设备</span>
    </header>

    <div class="panel-body">
      <div class="hierarchy-block">
        <div class="hierarchy-head">
          <span class="hierarchy-title">接入系统</span>
          <span class="hierarchy-count">{{ stats.systemCount }} 个系统</span>
        </div>

        <div class="platform-list system-list" aria-label="系统列表">
          <button
            v-for="system in systems"
            :key="system.id"
            type="button"
            class="platform-item"
            :class="{ 'is-active': system.id === activeSystem.id }"
            :aria-pressed="system.id === activeSystem.id"
            @click="$emit('select-system', system.id)"
          >
            <span class="platform-avatar" aria-hidden="true">{{ initialOf(system.name) }}</span>
            <span class="platform-copy">
              <span class="platform-name">{{ system.name || '未命名系统' }}</span>
              <span class="platform-host">
                {{ hostOf(system.baseUrl) }} · {{ system.products.length }} 个产品
              </span>
            </span>
            <span class="platform-flag" :class="{ 'is-on': selectedCountInSystem(system, 'property') > 0 || selectedCountInSystem(system, 'event') > 0 }">
              属 {{ selectedCountInSystem(system, 'property') }} · 事 {{ selectedCountInSystem(system, 'event') }}
            </span>
          </button>
        </div>

        <div class="platform-actions">
          <button type="button" class="platform-btn" data-action="add-system" @click="$emit('add-system')">
            <span class="btn-plus" aria-hidden="true">+</span>
            新增系统
          </button>
          <button
            v-if="systems.length > 1"
            type="button"
            class="platform-btn is-danger"
            data-action="remove-system"
            @click="$emit('remove-system', activeSystem.id)"
          >
            删除当前系统
          </button>
        </div>

        <div class="config-form">
          <div class="field">
            <label class="field-label" for="cfg-name">系统名称</label>
            <input
              id="cfg-name"
              v-model.trim="activeSystem.name"
              class="control"
              type="text"
              placeholder="如 生产监控系统"
              autocomplete="off"
            />
          </div>

          <div class="field">
            <label class="field-label" for="cfg-base-url">系统地址（IP / 域名）</label>
            <input
              id="cfg-base-url"
              v-model.trim="activeSystem.baseUrl"
              class="control is-mono"
              type="text"
              placeholder="https://192.168.1.10:1667"
              autocomplete="off"
              spellcheck="false"
            />
            <p class="field-hint">
              同一系统下的多个产品与设备共用该地址；可填写
              <code>http(s)://IP:端口</code> 或相对路径。
            </p>
          </div>

          <label class="proxy-toggle">
            <input v-model="activeSystem.viaProxy" type="checkbox" />
            <span class="proxy-copy">
              <strong>经本地代理转发</strong>
              <small>解决跨域限制；相对地址或同源地址会自动直连</small>
            </span>
          </label>
        </div>
      </div>

      <div class="hierarchy-block">
        <div class="hierarchy-head">
          <span class="hierarchy-title">产品列表</span>
          <span class="hierarchy-count">
            {{ activeSystem.products.length }} 个产品 · 属性目标 {{ selectedCountInSystem(activeSystem, 'property') }} 台 · 事件目标 {{ selectedCountInSystem(activeSystem, 'event') }} 台
          </span>
        </div>

        <div class="list-search">
          <input
            v-model.trim="productQuery"
            type="search"
            class="list-search-input"
            placeholder="搜索产品名称或产品 ID"
            autocomplete="off"
          />
          <span class="list-search-hint">{{ filteredProducts.length }} / {{ activeSystem.products.length }} 个产品</span>
        </div>

        <div class="platform-list product-list product-cards" aria-label="产品列表">
          <section
            v-for="product in filteredProducts"
            :key="product.id"
            class="product-card"
            :class="{ 'is-active': product.id === activeProduct.id }"
            :data-product-row="product.id"
          >
            <div class="product-card-head">
              <button
                type="button"
                class="platform-item product-item product-card-toggle"
                :class="{ 'is-active': product.id === activeProduct.id }"
                :aria-expanded="product.id === activeProduct.id"
                :aria-pressed="product.id === activeProduct.id"
                @click="$emit('select-product', product.id)"
              >
                <span class="platform-avatar is-product" aria-hidden="true">产</span>
                <span class="platform-copy">
                  <span class="platform-name">{{ product.name || product.productId || '未命名产品' }}</span>
                  <span class="platform-host">
                    {{ product.productId || '未填写产品 ID' }} · {{ product.devices.length }} 台设备
                  </span>
                </span>
                <span class="platform-flag" :class="{ 'is-on': selectedCountIn(product, 'property') > 0 || selectedCountIn(product, 'event') > 0 }">
                  {{ selectedCountIn(product, 'property') }}/{{ product.devices.length }} 属 · {{ selectedCountIn(product, 'event') }}/{{ product.devices.length }} 事
                </span>
                <svg class="product-chevron" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="m4.5 6.5 3.5 3.5 3.5-3.5"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.6"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  />
                </svg>
              </button>
              <button
                v-if="activeSystem.products.length > 1"
                type="button"
                class="product-del"
                :data-action="product.id === activeProduct.id ? 'remove-product' : null"
                :aria-label="`删除产品 ${product.name || product.productId || '未命名产品'}`"
                title="删除产品"
                @click="$emit('remove-product', product.id)"
              >
                ×
              </button>
            </div>

            <button
              v-if="product.id !== activeProduct.id"
              type="button"
              class="product-summary"
              @click="$emit('select-product', product.id)"
            >
              <span class="summary-line">
                <span class="summary-tag" :class="{ 'is-custom': !!product.thingModel }">
                  {{ product.thingModel ? '已上传物模型' : '内置示例物模型' }}
                </span>
                <span class="summary-model">{{ product.thingModel?.fileName || '文档示例物模型' }}</span>
              </span>
              <span class="summary-line">
                <span class="summary-label">设备</span>
                <span class="summary-devices">{{ deviceNamesOf(product) }}</span>
              </span>
              <span class="summary-expand">点击展开产品配置、物模型与设备列表</span>
            </button>

            <div v-else class="product-card-body">
              <div class="config-form product-form">
                <div class="field-grid">
                  <div class="field">
                    <label class="field-label" for="cfg-product-name">产品名称</label>
                    <input
                      id="cfg-product-name"
                      v-model.trim="activeProduct.name"
                      class="control"
                      type="text"
                      placeholder="如 噪声监测产品"
                      autocomplete="off"
                    />
                  </div>
                  <div class="field">
                    <label class="field-label" for="cfg-product-id">产品 ID</label>
                    <input
                      id="cfg-product-id"
                      v-model.trim="activeProduct.productId"
                      class="control is-mono"
                      type="text"
                      placeholder="ProductId"
                      autocomplete="off"
                      spellcheck="false"
                    />
                  </div>
                </div>

                <div class="field">
                  <label class="field-label" for="cfg-product-key">产品 Key</label>
                  <div class="input-affix">
                    <input
                      id="cfg-product-key"
                      v-model.trim="activeProduct.productKey"
                      class="control is-mono"
                      :type="showKey ? 'text' : 'password'"
                      placeholder="Base64 编码的产品密钥"
                      autocomplete="off"
                      spellcheck="false"
                    />
                    <button
                      type="button"
                      class="affix-btn"
                      :aria-label="showKey ? '隐藏产品 Key' : '显示产品 Key'"
                      :aria-pressed="showKey"
                      @click="showKey = !showKey"
                    >
                      {{ showKey ? '隐藏' : '显示' }}
                    </button>
                  </div>
                  <p class="field-hint">每个产品独立配置，仅用于浏览器本地计算 HMAC 签名，不会随请求发送。</p>
                </div>

                <div class="field-grid">
                  <div class="field">
                    <label class="field-label" for="cfg-method">签名算法</label>
                    <select id="cfg-method" v-model="activeProduct.method" class="control">
                      <option
                        v-for="option in METHOD_OPTIONS"
                        :key="option.value"
                        :value="option.value"
                      >
                        {{ option.label }}
                      </option>
                    </select>
                  </div>
                  <div class="field">
                    <label class="field-label" for="cfg-ttl">Token 有效期</label>
                    <div class="input-suffix">
                      <input
                        id="cfg-ttl"
                        v-model="activeProduct.ttlSeconds"
                        class="control"
                        type="number"
                        min="1"
                        step="60"
                        inputmode="numeric"
                      />
                      <span>秒</span>
                    </div>
                  </div>
                </div>
              </div>

              <div class="product-section model-upload">
                <div class="model-upload-head">
                  <span class="field-label">物模型文件</span>
                  <span class="model-badge" :class="{ 'is-custom': uploadedModel }">
                    {{ uploadedModel ? '已上传' : '内置示例' }}
                  </span>
                </div>
                <input
                  id="cfg-model-file"
                  class="model-file-input"
                  type="file"
                  accept=".json,application/json"
                  @change="handleModelFile"
                />
                <div class="model-card" :class="{ 'is-custom': uploadedModel }">
                  <div class="model-copy">
                    <strong class="model-name" :title="effectiveModel.fileName">{{ effectiveModel.fileName }}</strong>
                    <span class="model-stats">{{ modelStats.propertyCount }} 个属性 · {{ modelStats.eventCount }} 个事件</span>
                    <span
                      class="model-fields"
                      :title="`属性：${modelPropertyNames}；事件：${modelEventNames}`"
                    >
                      属性：{{ modelPropertyNames }}；事件：{{ modelEventNames }}
                    </span>
                  </div>
                  <div class="model-actions">
                    <button type="button" class="model-btn" @click="triggerModelUpload">
                      {{ uploadedModel ? '更换文件' : '上传 JSON' }}
                    </button>
                    <button v-if="uploadedModel" type="button" class="model-btn is-danger" @click="clearModel">
                      移除
                    </button>
                  </div>
                </div>
                <p v-if="modelError" class="model-error" role="alert">{{ modelError }}</p>
                <p class="field-hint">
                  当前产品专属物模型；上传后属性与事件表单按该文件生成，内容仅保存在本机浏览器。
                </p>
              </div>

              <div class="product-section device-section">
                <div class="product-section-head">
                  <span class="field-label">设备列表</span>
                  <span class="section-count">
                    {{ activeProduct.devices.length }} 台 · 属性目标 {{ selectedCountIn(activeProduct, 'property') }} 台 · 事件目标 {{ selectedCountIn(activeProduct, 'event') }} 台
                  </span>
                  <button
                    type="button"
                    class="model-btn import-device-btn"
                    data-action="import-devices"
                    :disabled="importingDevices"
                    @click="triggerDeviceImport"
                  >
                    {{ importingDevices ? '解析中…' : '上传 Excel' }}
                  </button>
                  <button
                    type="button"
                    class="model-btn add-device-btn"
                    data-action="add-device"
                    @click="$emit('add-device')"
                  >
                    <span class="btn-plus" aria-hidden="true">+</span>
                    新增设备
                  </button>
                </div>
                <input
                  id="cfg-device-file"
                  class="model-file-input"
                  type="file"
                  accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  @change="handleDeviceFile"
                />
                <p class="device-import-hint">
                  第一行为表头（包含 DeviceName 或 设备名称 列），其余每行一台设备；导入后替换当前产品的设备列表。
                </p>
                <p v-if="deviceImportError" class="model-error" role="alert">{{ deviceImportError }}</p>
                <p v-if="deviceImportResult" class="import-note" role="status">{{ deviceImportResult }}</p>

                <div class="list-search">
                  <input
                    v-model.trim="deviceQuery"
                    type="search"
                    class="list-search-input"
                    placeholder="搜索设备名称"
                    autocomplete="off"
                  />
                  <span class="list-search-hint">{{ filteredDevices.length }} / {{ activeProduct.devices.length }} 台</span>
                </div>

                <div class="device-list" aria-label="设备列表">
                  <div
                    v-for="device in pagedDevices"
                    :key="device.id"
                    class="device-row"
                    :class="{ 'is-active': device.id === activeDevice.id }"
                  >
                    <div class="device-targets" role="group" :aria-label="`设置设备 ${device.deviceName || '未命名设备'} 的上报目标`">
                      <label class="device-target" :title="`属性上报目标：${deviceSelectedOf(device, 'property') ? '已选' : '未选'}`">
                        <input
                          v-model="device.propertySelected"
                          type="checkbox"
                          :aria-label="`将设备 ${device.deviceName || '未命名设备'} 设为属性上报目标`"
                        />
                        <span>属</span>
                      </label>
                      <label class="device-target" :title="`事件上报目标：${deviceSelectedOf(device, 'event') ? '已选' : '未选'}`">
                        <input
                          v-model="device.eventSelected"
                          type="checkbox"
                          :aria-label="`将设备 ${device.deviceName || '未命名设备'} 设为事件上报目标`"
                        />
                        <span>事</span>
                      </label>
                    </div>
                    <button
                      type="button"
                      class="device-select"
                      :aria-pressed="device.id === activeDevice.id"
                      @click="$emit('select-device', device.id)"
                    >
                      <span class="device-copy">
                        <span class="device-name">{{ device.deviceName || '未命名设备' }}</span>
                        <span class="device-sub">{{ targetSummaryOf(device) }}</span>
                      </span>
                      <span v-if="device.id === activeDevice.id" class="device-current">当前</span>
                    </button>
                    <button
                      v-if="activeProduct.devices.length > 1"
                      type="button"
                      class="device-del"
                      :data-action="device.id === activeDevice.id ? 'remove-device' : null"
                      :aria-label="`删除设备 ${device.deviceName || '未命名设备'}`"
                      title="删除设备"
                      @click="$emit('remove-device', device.id)"
                    >
                      ×
                    </button>
                  </div>
                  <p v-if="!filteredDevices.length" class="list-empty">没有匹配的设备，清空搜索关键词试试</p>
                </div>
                <div v-if="devicePageCount > 1" class="device-pager">
                  <button type="button" class="model-btn" :disabled="devicePage <= 1" @click="devicePage -= 1">
                    上一页
                  </button>
                  <span class="pager-text">第 {{ Math.min(devicePage, devicePageCount) }} / {{ devicePageCount }} 页</span>
                  <button
                    type="button"
                    class="model-btn"
                    :disabled="devicePage >= devicePageCount"
                    @click="devicePage += 1"
                  >
                    下一页
                  </button>
                </div>

                <div class="config-form device-form">
                  <div class="field">
                    <label class="field-label" for="cfg-device-name">设备名称（DeviceName）</label>
                    <input
                      id="cfg-device-name"
                      v-model.trim="activeDevice.deviceName"
                      class="control is-mono"
                      type="text"
                      placeholder="DeviceName"
                      autocomplete="off"
                      spellcheck="false"
                    />
                    <p class="field-hint">
                      同一产品下的设备共用产品 ID、产品 Key 与物模型；每台设备可分别勾选“属”“事”作为属性 / 事件上报目标，
                      可只上报属性或只上报事件；每台设备分别生成 Token 与 Topic。
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </section>
          <p v-if="!filteredProducts.length" class="list-empty">没有匹配的产品，清空搜索关键词试试</p>
        </div>

        <div class="platform-actions">
          <button type="button" class="platform-btn" data-action="add-product" @click="$emit('add-product')">
            <span class="btn-plus" aria-hidden="true">+</span>
            新增产品
          </button>
        </div>
      </div>

      <p class="sample-note">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.4" />
          <path d="M8 7.2v4M8 4.6v.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        配置仅保存在本机浏览器；推送时按各目标设备分别生成 Token 与请求。
      </p>
    </div>
  </section>
</template>

<style scoped>
.config-panel {
  overflow: hidden;
}

.config-panel .panel-head {
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.config-panel .panel-head > div {
  min-width: 0;
}

.config-panel .panel-subtitle {
  overflow-wrap: anywhere;
}

.mode-chip {
  flex: none;
  padding: 3px 9px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.platform-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-height: 232px;
  padding-right: 2px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #c9d4e3 transparent;
}

.platform-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--line);
  border-radius: 11px;
  background: #fff;
  text-align: left;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}

.platform-item:hover {
  border-color: #b7c9e6;
  background: #fafcff;
}

.platform-item.is-active {
  border-color: #9bbbf2;
  background: var(--brand-soft);
  box-shadow: inset 3px 0 0 var(--brand);
}

.platform-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-size: 12.5px;
  font-weight: 700;
}

.platform-item.is-active .platform-avatar {
  background: var(--brand);
  color: #fff;
}

.platform-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.platform-name {
  overflow: hidden;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-host {
  overflow: hidden;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.platform-flag {
  flex: none;
  padding: 2px 6px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
  white-space: nowrap;
}

.platform-flag.is-on {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.platform-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.platform-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 12px;
  font-weight: 600;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.platform-btn svg {
  width: 13px;
  height: 13px;
}

.platform-btn:hover {
  border-color: #c2d5f8;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.platform-btn.is-danger {
  border-color: #f0c7ce;
  color: var(--danger);
}

.platform-btn.is-danger:hover {
  border-color: #e5aab3;
  background: var(--danger-soft);
  color: var(--danger);
}

.config-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
  margin-top: 15px;
  padding-top: 15px;
  border-top: 1px dashed var(--line-strong);
}

.field-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
}

.input-affix {
  position: relative;
}

.input-affix .control {
  padding-right: 58px;
}

.affix-btn {
  position: absolute;
  top: 50%;
  right: 6px;
  transform: translateY(-50%);
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
  transition: background-color 0.15s ease;
}

.affix-btn:hover {
  background: var(--brand-soft);
}

.input-suffix {
  position: relative;
}

.input-suffix .control {
  padding-right: 34px;
}

.input-suffix span {
  position: absolute;
  top: 50%;
  right: 12px;
  transform: translateY(-50%);
  color: var(--ink-faint);
  font-size: 12px;
  pointer-events: none;
}

.proxy-toggle {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 9px 11px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-muted);
  cursor: pointer;
}

.proxy-toggle input {
  flex: none;
  width: 15px;
  height: 15px;
  margin: 2px 0 0;
  accent-color: var(--brand);
}

.proxy-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.proxy-copy strong {
  color: var(--ink-soft);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.45;
}

.proxy-copy small {
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.45;
}

.model-upload {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.model-upload-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.model-badge {
  flex: none;
  padding: 1px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 10.5px;
  font-weight: 650;
  line-height: 1.6;
}

.model-badge.is-custom {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.model-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
  opacity: 0;
}

.model-card {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 11px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-muted);
}

.model-card.is-custom {
  border-color: #c9d9f7;
  background: #f7faff;
}

.model-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.model-name {
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 650;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.model-stats {
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.5;
}

.model-fields {
  display: -webkit-box;
  overflow: hidden;
  color: var(--ink-faint);
  font-size: 11px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.model-actions {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 5px;
}

.model-btn {
  height: 26px;
  padding: 0 8px;
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  background: #fff;
  color: var(--brand-dark);
  font-size: 11px;
  font-weight: 650;
  white-space: nowrap;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.model-btn:hover:not(:disabled) {
  border-color: #c2d5f8;
  background: var(--brand-soft);
}

.model-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.model-btn.is-danger {
  border-color: #f0c7ce;
  color: var(--danger);
}

.model-btn.is-danger:hover {
  border-color: #e5aab3;
  background: var(--danger-soft);
}

.model-error {
  margin: 0;
  padding: 7px 9px;
  border: 1px solid #f4c8ce;
  border-radius: 8px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 11.5px;
  line-height: 1.5;
}

.hierarchy-block + .hierarchy-block {
  margin-top: 16px;
  padding-top: 15px;
  border-top: 1px dashed var(--line-strong);
}

.hierarchy-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.hierarchy-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.4;
}

.hierarchy-count {
  overflow: hidden;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.system-list {
  max-height: 168px;
}

.product-list {
  max-height: 460px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: #c9d4e3 transparent;
}

.product-cards {
  gap: 10px;
}

.product-card {
  border: 1px solid var(--line);
  border-radius: 13px;
  background: #fff;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.product-card.is-active {
  border-color: #9bbbf2;
  box-shadow: 0 6px 18px rgba(46, 98, 196, 0.1);
}

.product-card-head {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px;
}

.product-item {
  padding-top: 7px;
  padding-bottom: 7px;
}

.product-card-toggle {
  flex: 1;
  min-width: 0;
  border-color: transparent;
  border-radius: 9px;
  background: transparent;
  box-shadow: none;
}

.product-card-toggle:hover {
  border-color: transparent;
  background: var(--surface-muted);
}

.product-card-toggle.is-active {
  border-color: transparent;
  background: var(--brand-soft);
  box-shadow: none;
}

.product-chevron {
  flex: none;
  width: 15px;
  height: 15px;
  color: var(--ink-faint);
  transition:
    transform 0.16s ease,
    color 0.15s ease;
}

.product-card.is-active .product-chevron {
  transform: rotate(180deg);
  color: var(--brand);
}

.product-del {
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: #fff;
  color: var(--ink-faint);
  font-size: 15px;
  line-height: 1;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.product-del:hover {
  border-color: #e5aab3;
  background: var(--danger-soft);
  color: var(--danger);
}

.product-summary {
  display: flex;
  flex-direction: column;
  gap: 5px;
  width: 100%;
  padding: 1px 14px 10px;
  border: 0;
  background: transparent;
  text-align: left;
}

.summary-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.summary-tag {
  flex: none;
  padding: 1px 7px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 10px;
  font-weight: 650;
  line-height: 1.6;
}

.summary-tag.is-custom {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.summary-model {
  min-width: 0;
  overflow: hidden;
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.summary-label {
  flex: none;
  color: var(--ink-faint);
  font-size: 10.5px;
  line-height: 1.5;
}

.summary-devices {
  min-width: 0;
  overflow: hidden;
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.summary-expand {
  color: var(--brand);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.5;
}

.product-summary:hover .summary-expand {
  text-decoration: underline;
}

.product-card-body {
  padding: 0 12px 14px;
  border-top: 1px dashed var(--line-strong);
}

.product-form {
  gap: 13px;
  margin-top: 12px;
  padding-top: 0;
  border-top: 0;
}

.product-section {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 14px;
  padding-top: 13px;
  border-top: 1px dashed var(--line-strong);
}

.product-section-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
}

.section-count {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.5;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.add-device-btn {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 3px;
  color: var(--brand-dark);
}

.import-device-btn {
  flex: none;
  color: var(--ink-soft);
}

.device-import-hint {
  margin: 0;
  color: var(--ink-faint);
  font-size: 11px;
  line-height: 1.5;
}

.import-note {
  margin: 0;
  padding: 7px 9px;
  border: 1px solid #b9e2cf;
  border-radius: 8px;
  background: var(--ok-soft);
  color: var(--ok);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.list-search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-bottom: 8px;
}

.list-search-input {
  flex: 1 1 140px;
  min-width: 0;
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: #fff;
  color: var(--ink);
  font-size: 11.5px;
}

.list-search-input:focus {
  border-color: #9bbbf2;
  outline: none;
  box-shadow: 0 0 0 3px rgba(26, 92, 224, 0.1);
}

.list-search-hint {
  flex: none;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10px;
}

.list-empty {
  margin: 0;
  padding: 10px 11px;
  border: 1px dashed var(--line-strong);
  border-radius: 9px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

.device-pager {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.pager-text {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10px;
}

.device-form {
  gap: 12px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px dashed var(--line);
}

.platform-avatar.is-product {
  background: #eef4ff;
  color: var(--brand-dark);
  font-size: 11px;
  letter-spacing: 0.02em;
}

.btn-plus {
  font-family: var(--mono);
  font-size: 14px;
  font-weight: 600;
  line-height: 1;
}

.device-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 340px;
  padding-right: 2px;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #c9d4e3 transparent;
}

.device-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 5px 7px 5px 9px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fff;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.device-row.is-active {
  border-color: #9bbbf2;
  background: var(--brand-soft);
  box-shadow: inset 3px 0 0 var(--brand);
}

.device-targets {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 3px;
}

.device-target {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  cursor: pointer;
  color: var(--ink-faint);
  font-size: 10px;
  line-height: 1.3;
  user-select: none;
}

.device-target input {
  width: 13px;
  height: 13px;
  margin: 0;
  accent-color: var(--brand);
  cursor: pointer;
}

.device-select {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex: 1;
  gap: 8px;
  min-width: 0;
  padding: 2px 0;
  border: 0;
  background: transparent;
  text-align: left;
}

.device-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.device-name {
  overflow: hidden;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.device-sub {
  color: var(--ink-faint);
  font-size: 10.5px;
  line-height: 1.4;
}

.device-current {
  flex: none;
  padding: 1px 6px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: #fff;
  color: var(--brand-dark);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
}

.device-del {
  display: grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #fff;
  color: var(--ink-faint);
  font-size: 14px;
  line-height: 1;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.device-del:hover {
  border-color: #e5aab3;
  background: var(--danger-soft);
  color: var(--danger);
}

.sample-note {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 2px 0 0;
  padding: 10px 11px;
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 12px;
  line-height: 1.55;
}

.sample-note svg {
  flex: none;
  width: 15px;
  height: 15px;
  margin-top: 2px;
  color: var(--brand);
}

@media (max-width: 420px) {
  .field-grid {
    grid-template-columns: 1fr;
  }
}
</style>
