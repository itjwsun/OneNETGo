<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { getPlatformHost } from '../platforms.js'

const props = defineProps({
  systems: {
    type: Array,
    required: true,
  },
  kind: {
    type: String,
    default: 'property',
  },
  activeDeviceId: {
    type: String,
    default: '',
  },
  activeProductId: {
    type: String,
    default: '',
  },
  deviceCount: {
    type: Number,
    default: 0,
  },
  selectedCount: {
    type: Number,
    default: 0,
  },
  sending: {
    type: Boolean,
    default: false,
  },
  incompatibleNames: {
    type: String,
    default: '',
  },
})

const PAGE_SIZE = 40

const query = ref('')
const deviceQueries = reactive({})
const pages = reactive({})
const expanded = reactive(new Set())

const kindLabel = computed(() => (props.kind === 'event' ? '事件' : '属性'))
const queryText = computed(() => query.value.trim().toLowerCase())

watch(
  () => props.activeProductId,
  (id) => {
    if (!id) return
    expanded.add(id)
    if (!pages[id]) pages[id] = 1
  },
  { immediate: true },
)

function isSelected(device) {
  return props.kind === 'event' ? device?.eventSelected !== false : device?.propertySelected !== false
}

function setSelected(device, value) {
  if (!device) return
  if (props.kind === 'event') device.eventSelected = Boolean(value)
  else device.propertySelected = Boolean(value)
}

function setProductSelected(product, value) {
  for (const device of product?.devices || []) setSelected(device, value)
}

function toggleExpanded(productId) {
  if (expanded.has(productId)) expanded.delete(productId)
  else expanded.add(productId)
}

function setDeviceQuery(product, value) {
  deviceQueries[product.id] = value
  pages[product.id] = 1
}

function goPage(product, delta) {
  const view = views.value.get(product.id)
  if (!view) return
  pages[product.id] = Math.min(view.pageCount, Math.max(1, view.page + delta))
}

function hostOf(baseUrl) {
  return getPlatformHost(baseUrl)
}

const groups = computed(() =>
  props.systems
    .map((system) => ({
      system,
      products: (system.products || []).filter((product) => {
        if (!queryText.value) return true
        return [product.name, product.productId].some((value) =>
          String(value ?? '').toLowerCase().includes(queryText.value),
        )
      }),
    }))
    .filter((group) => group.products.length),
)

const matchedProductCount = computed(() =>
  groups.value.reduce((sum, group) => sum + group.products.length, 0),
)

const views = computed(() => {
  const result = new Map()
  for (const group of groups.value) {
    for (const product of group.products) {
      const devices = product.devices || []
      const keyword = String(deviceQueries[product.id] || '').trim().toLowerCase()
      const matched = keyword
        ? devices.filter((device) => String(device.deviceName ?? '').toLowerCase().includes(keyword))
        : devices
      const pageCount = Math.max(1, Math.ceil(matched.length / PAGE_SIZE))
      const page = Math.min(Math.max(1, pages[product.id] || 1), pageCount)
      const start = (page - 1) * PAGE_SIZE
      const selected = devices.reduce((sum, device) => sum + (isSelected(device) ? 1 : 0), 0)
      result.set(product.id, {
        expanded: !!queryText.value || expanded.has(product.id),
        total: matched.length,
        page,
        pageCount,
        devices: matched.slice(start, start + PAGE_SIZE),
        selected,
        allSelected: devices.length > 0 && selected === devices.length,
      })
    }
  }
  return result
})

function viewOf(product) {
  return views.value.get(product.id) || { expanded: false, total: 0, page: 1, pageCount: 1, devices: [], selected: 0, allSelected: false }
}

function selectOnlyActive() {
  const activeId = props.activeDeviceId
  for (const system of props.systems) {
    for (const product of system.products || []) {
      for (const device of product.devices || []) {
        setSelected(device, activeId ? device.id === activeId : false)
      }
    }
  }
}

function selectAll() {
  for (const system of props.systems) {
    for (const product of system.products || []) {
      for (const device of product.devices || []) {
        setSelected(device, true)
      }
    }
  }
}

function clearAll() {
  for (const system of props.systems) {
    for (const product of system.products || []) {
      for (const device of product.devices || []) {
        setSelected(device, false)
      }
    }
  }
}

function isActiveDevice(system, product, device) {
  return device.id === props.activeDeviceId && product.id === props.activeProductId
}
</script>

<template>
  <div class="target-bar">
    <div class="target-bar-head">
      <div class="target-bar-title">
        <h3>推送目标设备</h3>
        <span class="target-kind" :class="{ 'is-event': kind === 'event' }">{{ kindLabel }}上报目标</span>
        <span class="target-count">已选 {{ selectedCount }} / {{ deviceCount }} 台</span>
      </div>
      <div class="target-quick">
        <button type="button" class="mini-btn" :disabled="sending" @click="selectOnlyActive">仅当前设备</button>
        <button type="button" class="mini-btn" :disabled="sending" @click="selectAll">全选</button>
        <button type="button" class="mini-btn" :disabled="sending" @click="clearAll">清空</button>
      </div>
    </div>

    <div class="target-search">
      <input
        v-model.trim="query"
        type="search"
        class="search-input"
        placeholder="搜索产品名称或产品 ID"
        autocomplete="off"
      />
      <span class="search-hint">
        匹配 {{ matchedProductCount }} 个产品 · 点击产品展开设备，展开后可按设备名称筛选并分页
      </span>
    </div>

    <div v-if="groups.length" class="target-groups" role="group" aria-label="推送目标设备">
      <section v-for="group in groups" :key="group.system.id" class="target-group">
        <header class="target-group-head">
          <span class="target-group-title">{{ group.system.name || '未命名系统' }}</span>
          <span class="target-group-host">{{ hostOf(group.system.baseUrl) }}</span>
        </header>

        <article v-for="product in group.products" :key="product.id" class="target-product">
          <div class="target-product-head">
            <button
              type="button"
              class="target-product-toggle"
              :aria-expanded="viewOf(product).expanded"
              @click="toggleExpanded(product.id)"
            >
              <svg class="product-chevron" :class="{ 'is-open': viewOf(product).expanded }" viewBox="0 0 16 16" aria-hidden="true">
                <path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span class="target-product-name">{{ product.name || product.productId || '未命名产品' }}</span>
              <code v-if="product.productId" class="target-product-id">{{ product.productId }}</code>
              <span class="target-product-count">{{ viewOf(product).selected }}/{{ (product.devices || []).length }} 台</span>
            </button>
            <label class="target-product-check" :title="`全选本产品设备作为${kindLabel}上报目标`">
              <input
                type="checkbox"
                :checked="viewOf(product).allSelected"
                :disabled="sending"
                :aria-label="`全选产品 ${product.name || product.productId || '未命名产品'} 的设备`"
                @change="setProductSelected(product, $event.target.checked)"
              />
            </label>
          </div>

          <div v-if="viewOf(product).expanded" class="target-product-body">
            <div class="target-device-search">
              <input
                :value="deviceQueries[product.id] || ''"
                type="search"
                class="search-input is-compact"
                placeholder="筛选本产品设备名称"
                autocomplete="off"
                @input="setDeviceQuery(product, $event.target.value)"
              />
              <span class="search-hint">{{ viewOf(product).total }} 台匹配</span>
            </div>

            <div class="target-chips">
              <label
                v-for="device in viewOf(product).devices"
                :key="device.id"
                class="target-chip"
                :class="{
                  'is-checked': isSelected(device),
                  'is-active-device': isActiveDevice(group.system, product, device),
                }"
              >
                <input
                  type="checkbox"
                  :checked="isSelected(device)"
                  :disabled="sending"
                  @change="setSelected(device, $event.target.checked)"
                />
                <span class="target-chip-copy">
                  <span class="target-chip-name">{{ device.deviceName || '未命名设备' }}</span>
                </span>
                <span class="target-chip-kind" title="属性 / 事件上报目标状态">
                  属{{ device.propertySelected !== false ? '●' : '○' }} 事{{ device.eventSelected !== false ? '●' : '○' }}
                </span>
                <span v-if="isActiveDevice(group.system, product, device)" class="target-chip-tag">当前</span>
              </label>
            </div>

            <div v-if="viewOf(product).pageCount > 1" class="target-pager">
              <button
                type="button"
                class="mini-btn"
                :disabled="sending || viewOf(product).page <= 1"
                @click="goPage(product, -1)"
              >
                上一页
              </button>
              <span class="pager-text">第 {{ viewOf(product).page }} / {{ viewOf(product).pageCount }} 页</span>
              <button
                type="button"
                class="mini-btn"
                :disabled="sending || viewOf(product).page >= viewOf(product).pageCount"
                @click="goPage(product, 1)"
              >
                下一页
              </button>
            </div>
          </div>
        </article>
      </section>
    </div>
    <div v-else class="target-empty">没有匹配的产品，试试清空搜索关键词</div>

    <p v-if="selectedCount === 0" class="target-warning" role="alert">
      请至少选择一个{{ kindLabel }}上报目标设备
    </p>
    <p v-if="incompatibleNames" class="target-model-warning" role="status">
      物模型不一致：{{ incompatibleNames }} 与当前产品不同，发送时仍按当前产品的物模型生成同一请求体。
    </p>
    <p class="target-note">
      属性与事件的目标设备互相独立：勾选作用于当前页签（{{ kindLabel }}上报），切换页签可分别设置。请求预览与 Token 面板对应当前编辑设备；发送时按各已勾选设备分别生成 Token 与 Topic 并并行推送。
    </p>
  </div>
</template>

<style scoped>
.target-bar {
  padding: 14px 24px 15px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, #f7f9fd, #fdfefe);
}

.target-bar-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.target-bar-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.target-bar-title h3 {
  margin: 0;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.4;
}

.target-kind {
  padding: 2px 8px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: #fff;
  color: var(--brand-dark);
  font-size: 10.5px;
  font-weight: 650;
  line-height: 1.5;
}

.target-kind.is-event {
  border-color: #f0d7ad;
  background: var(--warn-soft);
  color: var(--warn);
}

.target-count {
  padding: 2px 8px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.5;
}

.target-quick {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.mini-btn {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: 8px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 11.5px;
  font-weight: 600;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.mini-btn:hover:not(:disabled) {
  border-color: #c2d5f8;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.mini-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.target-search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-top: 10px;
}

.search-input {
  flex: 1 1 220px;
  min-width: 0;
  max-width: 340px;
  height: 30px;
  padding: 0 10px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: #fff;
  color: var(--ink);
  font-size: 12.5px;
}

.search-input.is-compact {
  flex: 1 1 180px;
  max-width: 260px;
  height: 26px;
  font-size: 11.5px;
}

.search-input:focus {
  border-color: #9bbbf2;
  outline: none;
  box-shadow: 0 0 0 3px rgba(26, 92, 224, 0.1);
}

.search-hint {
  color: var(--ink-faint);
  font-size: 11px;
  line-height: 1.5;
}

.target-groups {
  display: flex;
  flex-direction: column;
  gap: 9px;
  max-height: 328px;
  margin-top: 10px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: #c9d4e3 transparent;
}

.target-group {
  padding: 9px 11px 10px;
  border: 1px solid var(--line-strong);
  border-radius: 11px;
  background: #fff;
}

.target-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
}

.target-group-title {
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 700;
  line-height: 1.4;
}

.target-group-host {
  max-width: 260px;
  overflow: hidden;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.target-product {
  margin-top: 7px;
  padding-top: 7px;
  border-top: 1px dashed var(--line);
}

.target-group-head + .target-product {
  margin-top: 6px;
  padding-top: 0;
  border-top: 0;
}

.target-product-head {
  display: flex;
  align-items: center;
  gap: 6px;
}

.target-product-toggle {
  display: flex;
  align-items: center;
  flex: 1;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  text-align: left;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.target-product-toggle:hover {
  border-color: #dbe6f7;
  background: #fafcff;
}

.product-chevron {
  flex: none;
  width: 14px;
  height: 14px;
  color: var(--ink-faint);
  transition: transform 0.16s ease;
}

.product-chevron.is-open {
  transform: rotate(180deg);
  color: var(--brand);
}

.target-product-name {
  color: var(--ink);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.target-product-id {
  padding: 1px 6px;
  border: 1px solid #d7e3f8;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.5;
}

.target-product-count {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  line-height: 1.4;
}

.target-product-check {
  display: grid;
  place-items: center;
  flex: none;
  padding: 4px;
  cursor: pointer;
}

.target-product-check input {
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--brand);
  cursor: pointer;
}

.target-product-check input:disabled {
  cursor: not-allowed;
}

.target-product-body {
  padding: 6px 0 2px;
}

.target-device-search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-bottom: 7px;
}

.target-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.target-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  max-width: 100%;
  padding: 6px 9px;
  border: 1px solid var(--line-strong);
  border-radius: 9px;
  background: #fff;
  cursor: pointer;
  user-select: none;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}

.target-chip:hover {
  border-color: #b7c9e6;
}

.target-chip.is-active-device {
  border-color: #9bbbf2;
}

.target-chip.is-checked {
  border-color: #9bbbf2;
  background: var(--brand-soft);
  box-shadow: inset 0 0 0 1px rgba(26, 92, 224, 0.12);
}

.target-chip input {
  flex: none;
  width: 14px;
  height: 14px;
  margin: 0;
  accent-color: var(--brand);
}

.target-chip input:disabled {
  cursor: not-allowed;
}

.target-chip-copy {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.target-chip-name {
  max-width: 220px;
  overflow: hidden;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1.4;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.target-chip-kind {
  flex: none;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
}

.target-chip-tag {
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

.target-pager {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.pager-text {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
}

.target-empty {
  margin-top: 10px;
  padding: 12px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: #fff;
  color: var(--ink-faint);
  font-size: 12px;
  line-height: 1.5;
}

.target-warning {
  margin: 9px 0 0;
  color: var(--danger);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.5;
}

.target-model-warning {
  margin: 9px 0 0;
  padding: 7px 10px;
  border: 1px solid #f0d7ad;
  border-radius: 9px;
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.5;
}

.target-note {
  margin: 9px 0 0;
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

@media (max-width: 600px) {
  .target-bar {
    padding: 12px 14px 13px;
  }
}
</style>