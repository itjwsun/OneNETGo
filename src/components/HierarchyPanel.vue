<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { getHierarchyStats, getPlatformHost } from '../platforms.js'

const props = defineProps({
  systems: {
    type: Array,
    required: true,
  },
  activeSystem: {
    type: Object,
    default: null,
  },
  activeProduct: {
    type: Object,
    default: null,
  },
  activeDevice: {
    type: Object,
    default: null,
  },
})

const emit = defineEmits(['select-node'])

const PAGE_SIZE = 10

const stats = computed(() => getHierarchyStats(props.systems))
const query = ref('')
const expanded = reactive(new Set())
const pages = reactive({})

const queryText = computed(() => query.value.trim().toLowerCase())

watch(
  () => props.activeProduct?.id,
  (id) => {
    if (!id) return
    expanded.add(id)
    if (!pages[id]) pages[id] = 1
  },
  { immediate: true },
)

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

const views = computed(() => {
  const result = new Map()
  for (const group of groups.value) {
    for (const product of group.products) {
      const devices = product.devices || []
      const pageCount = Math.max(1, Math.ceil(devices.length / PAGE_SIZE))
      const page = Math.min(Math.max(1, pages[product.id] || 1), pageCount)
      const start = (page - 1) * PAGE_SIZE
      result.set(product.id, {
        expanded: !!queryText.value || expanded.has(product.id),
        page,
        pageCount,
        devices: devices.slice(start, start + PAGE_SIZE),
      })
    }
  }
  return result
})

function viewOf(product) {
  return (
    views.value.get(product.id) || { expanded: false, page: 1, pageCount: 1, devices: [] }
  )
}

function toggleExpanded(productId) {
  if (expanded.has(productId)) expanded.delete(productId)
  else expanded.add(productId)
}

function goPage(product, delta) {
  const view = viewOf(product)
  pages[product.id] = Math.min(view.pageCount, Math.max(1, view.page + delta))
}

function deviceSelectedOf(device, kind) {
  return kind === 'event' ? device?.eventSelected !== false : device?.propertySelected !== false
}

function selectedCountIn(product, kind) {
  return (product?.devices || []).filter((device) => deviceSelectedOf(device, kind)).length
}

function selectedCountInSystem(system, kind) {
  return (system?.products || []).reduce((sum, product) => sum + selectedCountIn(product, kind), 0)
}

function deviceCountInSystem(system) {
  return (system?.products || []).reduce((sum, product) => sum + (product.devices?.length || 0), 0)
}

function isActiveSystem(system) {
  return props.activeSystem?.id === system.id
}

function isActiveProduct(system, product) {
  return isActiveSystem(system) && props.activeProduct?.id === product.id
}

function isActiveDevice(system, product, device) {
  return isActiveProduct(system, product) && props.activeDevice?.id === device.id
}

function selectSystem(system) {
  emit('select-node', { systemId: system.id })
}

function selectProduct(system, product) {
  emit('select-node', { systemId: system.id, productId: product.id })
}

function selectDevice(system, product, device) {
  emit('select-node', { systemId: system.id, productId: product.id, deviceId: device.id })
}

function hostOf(baseUrl) {
  return getPlatformHost(baseUrl)
}
</script>

<template>
  <section class="panel hierarchy-panel" aria-label="系统、产品与设备总览">
    <header class="panel-head hierarchy-panel-head">
      <div>
        <h2 class="panel-title">系统与设备总览</h2>
        <p class="panel-subtitle">按系统查看对应的产品列表与设备列表，点击即可切换当前编辑节点</p>
      </div>
      <div class="hierarchy-summary" aria-label="全局统计">
        <span class="summary-chip">{{ stats.systemCount }} 系统</span>
        <span class="summary-chip">{{ stats.productCount }} 产品</span>
        <span class="summary-chip">{{ stats.deviceCount }} 设备</span>
        <span class="summary-chip is-selected">属性 {{ stats.selectedPropertyCount }}</span>
        <span class="summary-chip is-selected">事件 {{ stats.selectedEventCount }}</span>
      </div>
    </header>

    <div class="panel-body">
      <div class="list-search">
        <input
          v-model.trim="query"
          type="search"
          class="list-search-input"
          placeholder="搜索产品名称或产品 ID"
          autocomplete="off"
        />
        <span class="list-search-hint">
          {{ stats.productCount }} 个产品 · 设备按产品折叠并分页
        </span>
      </div>

      <div v-if="!systems.length" class="tree-empty">暂无系统配置</div>
      <div v-else-if="!groups.length" class="tree-empty">没有匹配的产品，清空搜索关键词试试</div>
      <div v-else class="tree-systems">
        <section
          v-for="group in groups"
          :key="group.system.id"
          class="tree-system"
          :class="{ 'is-active': isActiveSystem(group.system) }"
        >
          <button
            type="button"
            class="tree-system-head"
            :aria-pressed="isActiveSystem(group.system)"
            @click="selectSystem(group.system)"
          >
            <span class="tree-system-title-row">
              <span class="tree-system-name">{{ group.system.name || '未命名系统' }}</span>
              <span v-if="isActiveSystem(group.system)" class="tree-current">当前系统</span>
            </span>
            <span class="tree-system-host" :title="group.system.baseUrl">{{ hostOf(group.system.baseUrl) }}</span>
            <span class="tree-system-meta">
              <span>{{ group.products.length }} / {{ group.system.products.length }} 个产品</span>
              <span>{{ deviceCountInSystem(group.system) }} 台设备</span>
              <span>属性 {{ selectedCountInSystem(group.system, 'property') }} 台</span>
              <span>事件 {{ selectedCountInSystem(group.system, 'event') }} 台</span>
              <span class="tree-transport" :class="{ 'is-direct': group.system.viaProxy === false }">
                {{ group.system.viaProxy === false ? '直连' : '本地代理' }}
              </span>
            </span>
          </button>

          <div class="tree-products">
            <article
              v-for="product in group.products"
              :key="product.id"
              class="tree-product"
              :class="{ 'is-active': isActiveProduct(group.system, product) }"
            >
              <div class="tree-product-head-row">
                <button
                  type="button"
                  class="tree-product-head"
                  :aria-pressed="isActiveProduct(group.system, product)"
                  @click="selectProduct(group.system, product)"
                >
                  <span class="tree-product-icon" aria-hidden="true">产</span>
                  <span class="tree-product-copy">
                    <span class="tree-product-title-row">
                      <span class="tree-product-name">{{ product.name || product.productId || '未命名产品' }}</span>
                      <span v-if="isActiveProduct(group.system, product)" class="tree-current">当前产品</span>
                    </span>
                    <span class="tree-product-meta">
                      <code v-if="product.productId" class="tree-product-id">{{ product.productId }}</code>
                      <span class="tree-product-count">属性 {{ selectedCountIn(product, 'property') }}/{{ product.devices.length }} · 事件 {{ selectedCountIn(product, 'event') }}/{{ product.devices.length }}</span>
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  class="tree-toggle"
                  :aria-expanded="viewOf(product).expanded"
                  :aria-label="`${viewOf(product).expanded ? '收起' : '展开'}产品 ${product.name || product.productId || '未命名产品'} 的设备`"
                  @click="toggleExpanded(product.id)"
                >
                  <svg class="tree-toggle-icon" :class="{ 'is-open': viewOf(product).expanded }" viewBox="0 0 16 16" aria-hidden="true">
                    <path d="m4.5 6.5 3.5 3.5 3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                  </svg>
                  <span class="tree-toggle-count">{{ product.devices.length }}</span>
                </button>
              </div>

              <div
                v-if="viewOf(product).expanded"
                class="tree-devices"
                role="group"
                :aria-label="`${product.name || '产品'} 设备列表`"
              >
                <button
                  v-for="device in viewOf(product).devices"
                  :key="device.id"
                  type="button"
                  class="tree-device"
                  :class="{
                    'is-active': isActiveDevice(group.system, product, device),
                  }"
                  :aria-pressed="isActiveDevice(group.system, product, device)"
                  :title="device.deviceName || '未命名设备'"
                  @click="selectDevice(group.system, product, device)"
                >
                  <span class="tree-device-flags">
                    <span
                      class="tree-flag"
                      :class="{ 'is-on': deviceSelectedOf(device, 'property') }"
                      title="属性上报目标"
                    >属</span>
                    <span
                      class="tree-flag is-event"
                      :class="{ 'is-on': deviceSelectedOf(device, 'event') }"
                      title="事件上报目标"
                    >事</span>
                  </span>
                  <span class="tree-device-name">{{ device.deviceName || '未命名设备' }}</span>
                  <span v-if="isActiveDevice(group.system, product, device)" class="tree-current">当前</span>
                </button>

                <div v-if="viewOf(product).pageCount > 1" class="tree-pager">
                  <button
                    type="button"
                    class="tree-page-btn"
                    :disabled="viewOf(product).page <= 1"
                    @click="goPage(product, -1)"
                  >
                    上一页
                  </button>
                  <span class="tree-pager-text">第 {{ viewOf(product).page }} / {{ viewOf(product).pageCount }} 页</span>
                  <button
                    type="button"
                    class="tree-page-btn"
                    :disabled="viewOf(product).page >= viewOf(product).pageCount"
                    @click="goPage(product, 1)"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </article>
          </div>
        </section>
      </div>

      <p class="tree-note">
        <span class="tree-note-mark" aria-hidden="true"></span>
        设备默认按产品折叠，点击右侧箭头展开查看并分页浏览；“属 / 事”标记表示该设备分别作为属性 / 事件上报目标，两者可只选其一。
      </p>
    </div>
  </section>
</template>

<style scoped>
.hierarchy-panel {
  overflow: hidden;
}

.hierarchy-panel-head {
  flex-direction: column;
  align-items: flex-start;
  gap: 9px;
}

.hierarchy-panel-head > div {
  min-width: 0;
}

.hierarchy-panel .panel-subtitle {
  overflow-wrap: anywhere;
}

.hierarchy-summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
}

.summary-chip {
  padding: 2px 7px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 650;
  line-height: 1.55;
  white-space: nowrap;
}

.summary-chip.is-selected {
  border-color: #c9d9f7;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.hierarchy-panel .panel-body {
  padding: 15px 16px 17px;
}

.list-search {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  margin-bottom: 9px;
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

.tree-systems {
  display: flex;
  flex-direction: column;
  gap: 12px;
  max-height: 620px;
  overflow-y: auto;
  padding-right: 2px;
  scrollbar-width: thin;
  scrollbar-color: #c9d4e3 transparent;
}

.tree-product-head-row {
  display: flex;
  align-items: flex-start;
  gap: 4px;
}

.tree-product-head-row .tree-product-head {
  flex: 1;
  width: auto;
  min-width: 0;
}

.tree-toggle {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px;
  margin-top: 6px;
  padding: 2px 6px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #fff;
  color: var(--ink-faint);
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.tree-toggle:hover {
  border-color: #b7c9e6;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.tree-toggle-icon {
  width: 13px;
  height: 13px;
  transition: transform 0.16s ease;
}

.tree-toggle-icon.is-open {
  transform: rotate(180deg);
}

.tree-toggle-count {
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.4;
}

.tree-pager {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 0 1px;
}

.tree-page-btn {
  height: 22px;
  padding: 0 7px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 10px;
  font-weight: 600;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.tree-page-btn:hover:not(:disabled) {
  border-color: #c2d5f8;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.tree-page-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.tree-pager-text {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 9.5px;
}

.tree-system {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 13px;
  background: #fff;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease;
}

.tree-system.is-active {
  border-color: #9bbbf2;
  box-shadow: 0 6px 16px rgba(46, 98, 196, 0.09);
}

.tree-system-head {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 9px 11px 10px;
  border: 0;
  border-bottom: 1px solid var(--line);
  background: var(--surface-muted);
  text-align: left;
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease;
}

.tree-system-head:hover {
  background: #f1f6ff;
}

.tree-system.is-active .tree-system-head {
  border-bottom-color: #b9cdf4;
  background: var(--brand-soft);
}

.tree-system-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px;
  min-width: 0;
}

.tree-system-name {
  color: var(--ink);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.tree-system-host {
  overflow: hidden;
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 10px;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-system-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 7px;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.45;
}

.tree-transport {
  padding: 0 5px;
  border: 1px solid #d7e3f8;
  border-radius: 999px;
  background: #fff;
  color: var(--brand-dark);
  font-family: var(--sans);
  font-size: 9px;
  font-weight: 600;
  line-height: 1.6;
}

.tree-transport.is-direct {
  border-color: #b9e2cf;
  color: var(--ok);
}

.tree-products {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 9px 9px 10px;
}

.tree-product {
  border: 1px solid var(--line);
  border-radius: 10px;
  background: #fcfdff;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.tree-product.is-active {
  border-color: #9bbbf2;
  background: #f5f9ff;
  box-shadow: inset 3px 0 0 var(--brand);
}

.tree-product-head {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  width: 100%;
  padding: 7px 8px 6px;
  border: 0;
  background: transparent;
  text-align: left;
}

.tree-product-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  background: #eef4ff;
  color: var(--brand-dark);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.tree-product.is-active .tree-product-icon {
  background: var(--brand);
  color: #fff;
}

.tree-product-copy {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.tree-product-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.tree-product-name {
  color: var(--ink);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.tree-product-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 6px;
}

.tree-product-id {
  max-width: 100%;
  overflow: hidden;
  padding: 0 5px;
  border-radius: 4px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.55;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-product-count {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 9.5px;
  line-height: 1.5;
}

.tree-devices {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 7px 7px 8px;
}

.tree-device {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: #fff;
  text-align: left;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    box-shadow 0.15s ease;
}

.tree-device:hover {
  border-color: #b7c9e6;
  background: #fafcff;
}

.tree-device.is-active {
  border-color: #9bbbf2;
  background: var(--brand-soft);
  box-shadow: inset 2px 0 0 var(--brand);
}

.tree-device-flags {
  display: flex;
  flex: none;
  gap: 2px;
}

.tree-flag {
  display: grid;
  place-items: center;
  width: 14px;
  height: 14px;
  border: 1px solid #c3d0e1;
  border-radius: 4px;
  background: #fff;
  color: #a9b6c7;
  font-family: var(--sans);
  font-size: 9px;
  font-weight: 650;
  line-height: 1;
}

.tree-flag.is-on {
  border-color: var(--brand);
  background: var(--brand);
  color: #fff;
}

.tree-flag.is-event.is-on {
  border-color: var(--warn);
  background: var(--warn);
}

.tree-device-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.45;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tree-device.is-active .tree-device-name {
  color: var(--brand-dark);
}

.tree-current {
  flex: none;
  padding: 0 5px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: #fff;
  color: var(--brand-dark);
  font-family: var(--sans);
  font-size: 9px;
  font-weight: 650;
  line-height: 1.6;
  white-space: nowrap;
}

.tree-note {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 12px 0 0;
  padding: 8px 9px;
  border-radius: 9px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 10.5px;
  line-height: 1.55;
}

.tree-note-mark {
  flex: none;
  width: 8px;
  height: 8px;
  margin-top: 3px;
  border-radius: 3px;
  background: var(--brand);
  box-shadow: 0 0 0 2px rgba(26, 92, 224, 0.14);
}

.tree-empty {
  padding: 14px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 12px;
  text-align: center;
}
</style>
