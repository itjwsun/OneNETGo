<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  batchReportUrl,
  deleteRoster,
  fetchBatchStatus,
  fetchBatchTasks,
  fetchDeviceIndex,
  fetchDevicePage,
  importDeviceText,
  pauseBatch,
  previewBatch,
  resumeBatch,
  setRosterDefaults,
  startBatch,
  stopBatch,
  syncProductDevices,
} from '../api/batch.js'
import { CONCURRENCY_OPTIONS } from '../config.js'

const props = defineProps({
  systemId: {
    type: String,
    default: '',
  },
  systemName: {
    type: String,
    default: '',
  },
  productRowId: {
    type: String,
    default: '',
  },
  productName: {
    type: String,
    default: '',
  },
  devices: {
    type: Array,
    default: () => [],
  },
  kind: {
    type: String,
    default: 'property',
  },
  buildPayload: {
    type: Function,
    default: null,
  },
})

const scopeMode = ref('product')
const mode = ref('random')
const concurrency = ref(8)
const ratePerSecond = ref(0)
const repeatIntervalSeconds = ref(0)
const concurrencyOptions = [...CONCURRENCY_OPTIONS, 64]

const preview = reactive({ loading: false, total: 0, products: [], skipped: [], error: '' })
const roster = reactive({ loading: false, count: 0, hasRoster: false, error: '' })
const rosterPage = reactive({ offset: 0, limit: 20, query: '', total: 0, items: [], loading: false })
const task = ref(null)
const recent = ref(null)
const busy = ref(false)
const message = reactive({ type: '', text: '' })

const kindLabel = computed(() => (props.kind === 'event' ? '设备事件上报' : '设备属性上报'))
const isRunning = computed(() => task.value?.status === 'running')
const isPaused = computed(() => task.value?.status === 'paused')
const isActive = computed(() => isRunning.value || isPaused.value)
const counters = computed(() => task.value?.counters || { done: 0, ok: 0, fail: 0, skipped: 0, retries: 0 })
const progressPercent = computed(() => {
  const total = Number(task.value?.total) || 0
  if (!total) return 0
  const done = task.value?.repeatIntervalSeconds
    ? Number(task.value?.roundDone) || 0
    : Number(counters.value.done) || 0
  return Math.min(100, Math.round((done / total) * 100))
})
const scopeCount = computed(() => {
  if (scopeMode.value === 'product') {
    return preview.products.find((item) => item.productRowId === props.productRowId)?.count || 0
  }
  return preview.total
})
const elapsedText = computed(() => {
  const ms = Number(task.value?.elapsedMs) || 0
  if (!ms) return '—'
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)
  const hours = Math.floor(minutes / 60)
  if (hours) return `${hours} 小时 ${minutes % 60} 分`
  if (minutes) return `${minutes} 分 ${seconds % 60} 秒`
  return `${seconds} 秒`
})
const statusLabel = computed(() => {
  const status = task.value?.status
  if (status === 'running') return { text: '运行中', cls: 'is-running' }
  if (status === 'paused') return { text: '已暂停', cls: 'is-paused' }
  if (status === 'completed') return { text: '已完成', cls: 'is-ok' }
  if (status === 'stopped') return { text: '已停止', cls: 'is-stopped' }
  if (status === 'interrupted') return { text: '已中断', cls: 'is-stopped' }
  if (status === 'failed') return { text: '已失败', cls: 'is-error' }
  return { text: '空闲', cls: 'is-idle' }
})
const skippedText = computed(() =>
  (preview.skipped || []).map((item) => `${item.label}：${item.reason}`).join('；'),
)

function statusTextOf(status) {
  if (status === 'running') return '运行中'
  if (status === 'paused') return '已暂停'
  if (status === 'completed') return '已完成'
  if (status === 'stopped') return '已停止'
  if (status === 'interrupted') return '被中断'
  if (status === 'failed') return '已失败'
  return '未知'
}

async function refreshRecent() {
  try {
    const data = await fetchBatchTasks()
    const items = Array.isArray(data.tasks) ? data.tasks : []
    recent.value =
      items.find((item) => ['interrupted', 'stopped', 'paused'].includes(item.status)) || null
  } catch {
    recent.value = null
  }
}

async function handleResumeRecent() {
  if (!recent.value?.id) return
  busy.value = true
  try {
    task.value = await resumeBatch(recent.value.id)
    recent.value = null
    setMessage('ok', '已按断点继续上次任务，可能重复少量设备')
    schedulePoll(task.value.id)
  } catch (error) {
    setMessage('error', error?.message || '继续上次任务失败')
  } finally {
    busy.value = false
  }
}

async function handleStopRecent() {
  if (!recent.value?.id) return
  busy.value = true
  try {
    await stopBatch(recent.value.id)
    recent.value = null
  } catch (error) {
    setMessage('error', error?.message || '停止上次任务失败')
  } finally {
    busy.value = false
  }
}

function setMessage(type, text) {
  message.type = type
  message.text = text || ''
}

function scopePayload() {
  return {
    kind: props.kind,
    mode: mode.value,
    systemId: props.systemId,
    productRowIds: scopeMode.value === 'product' && props.productRowId ? [props.productRowId] : [],
  }
}

let previewTimer = null
async function refreshPreview() {
  preview.loading = true
  try {
    const data = await previewBatch(scopePayload())
    preview.total = Number(data.total) || 0
    preview.products = Array.isArray(data.products) ? data.products : []
    preview.skipped = Array.isArray(data.skipped) ? data.skipped : []
    preview.error = ''
  } catch (error) {
    preview.error = error?.message || '无法预检目标设备'
    preview.total = 0
    preview.products = []
    preview.skipped = []
  } finally {
    preview.loading = false
  }
}

function schedulePreview() {
  clearTimeout(previewTimer)
  previewTimer = setTimeout(refreshPreview, 200)
}

async function refreshRoster() {
  if (!props.productRowId) return
  roster.loading = true
  try {
    const data = await fetchDeviceIndex()
    const meta = (data.products || []).find((item) => item.productRowId === props.productRowId)
    roster.hasRoster = Boolean(meta)
    roster.count = meta ? meta.count : 0
    roster.error = ''
    if (meta) await loadRosterPage(0)
  } catch (error) {
    roster.error = error?.message || '无法读取服务端设备名单'
  } finally {
    roster.loading = false
  }
}

async function loadRosterPage(offset) {
  if (!props.productRowId || !roster.hasRoster) return
  rosterPage.loading = true
  try {
    const data = await fetchDevicePage({
      productRowId: props.productRowId,
      offset,
      limit: rosterPage.limit,
      query: rosterPage.query.trim(),
    })
    rosterPage.offset = Number(data.offset) || 0
    rosterPage.total = Number(data.total) || 0
    rosterPage.items = Array.isArray(data.items) ? data.items : []
  } catch (error) {
    setMessage('error', error?.message || '读取设备名单失败')
  } finally {
    rosterPage.loading = false
  }
}

function searchRoster() {
  loadRosterPage(0)
}

function nextRosterPage() {
  if (rosterPage.offset + rosterPage.limit >= rosterPage.total) return
  loadRosterPage(rosterPage.offset + rosterPage.limit)
}

function prevRosterPage() {
  loadRosterPage(Math.max(0, rosterPage.offset - rosterPage.limit))
}

let pollTimer = null
function stopPolling() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function schedulePoll(id) {
  stopPolling()
  pollTimer = setTimeout(async () => {
    try {
      const snapshot = await fetchBatchStatus(id)
      task.value = snapshot
      if (snapshot.status === 'running' || snapshot.status === 'paused') {
        schedulePoll(id)
      } else {
        refreshRecent()
      }
    } catch {
      /* 轮询失败时下次任务操作会重新同步 */
    }
  }, 800)
}

async function handleStart() {
  if (busy.value || isActive.value) return
  const spec = {
    ...scopePayload(),
    concurrency: concurrency.value,
    ratePerSecond: Number(ratePerSecond.value) || 0,
    repeatIntervalSeconds: Number(repeatIntervalSeconds.value) || 0,
    retryMax: 2,
    timeoutMs: 15000,
  }
  if (mode.value === 'fixed') {
    const built = typeof props.buildPayload === 'function' ? props.buildPayload() : null
    if (!built?.payload) {
      setMessage('error', built?.error || '当前表单没有可上报的请求体')
      return
    }
    spec.payload = built.payload
    spec.eventIdentifier = built.eventIdentifier || ''
  }
  busy.value = true
  try {
    const snapshot = await startBatch(spec)
    task.value = snapshot
    setMessage('ok', `已启动${kindLabel.value}批量任务`)
    schedulePoll(snapshot.id)
  } catch (error) {
    setMessage('error', error?.message || '启动批量任务失败')
  } finally {
    busy.value = false
  }
}

async function handlePause() {
  if (!task.value?.id) return
  busy.value = true
  try {
    task.value = await pauseBatch(task.value.id)
    schedulePoll(task.value.id)
  } catch (error) {
    setMessage('error', error?.message || '暂停失败')
  } finally {
    busy.value = false
  }
}

async function handleResume() {
  if (!task.value?.id) return
  busy.value = true
  try {
    task.value = await resumeBatch(task.value.id)
    setMessage('ok', '已从断点继续，可能重复少量设备')
    schedulePoll(task.value.id)
  } catch (error) {
    setMessage('error', error?.message || '继续失败')
  } finally {
    busy.value = false
  }
}

async function handleStop() {
  if (!task.value?.id) return
  busy.value = true
  try {
    task.value = await stopBatch(task.value.id)
    stopPolling()
  } catch (error) {
    setMessage('error', error?.message || '停止失败')
  } finally {
    busy.value = false
  }
}

async function handleSyncDevices() {
  if (!props.productRowId) return
  if (!props.devices.length) {
    setMessage('error', '当前产品页面内没有设备，可改用导入文件')
    return
  }
  busy.value = true
  try {
    const result = await syncProductDevices({
      productRowId: props.productRowId,
      devices: props.devices,
      systemId: props.systemId,
    })
    setMessage('ok', `已写入服务端名单：${result.total} 台`)
    await refreshRoster()
    await refreshPreview()
  } catch (error) {
    setMessage('error', error?.message || '写入服务端名单失败')
  } finally {
    busy.value = false
  }
}

const fileInput = ref(null)

async function handleFileChange(event) {
  const file = event.target?.files?.[0]
  if (!file || !props.productRowId) return
  busy.value = true
  try {
    const text = await file.text()
    const result = await importDeviceText({
      productRowId: props.productRowId,
      text,
      mode: 'replace',
      systemId: props.systemId,
    })
    setMessage(
      'ok',
      `导入完成：新增 ${result.imported} 台，去重 ${result.duplicated} 台，名单共 ${result.total} 台`,
    )
    await refreshRoster()
    await refreshPreview()
  } catch (error) {
    setMessage('error', error?.message || '导入设备名单失败')
  } finally {
    busy.value = false
    if (fileInput.value) fileInput.value.value = ''
  }
}

async function handleDefaults(field, value) {
  if (!props.productRowId || !roster.hasRoster) return
  busy.value = true
  try {
    await setRosterDefaults({ productRowId: props.productRowId, [field]: value })
    await refreshRoster()
    await refreshPreview()
    setMessage('ok', '已更新该产品设备的批量上报范围')
  } catch (error) {
    setMessage('error', error?.message || '更新范围失败')
  } finally {
    busy.value = false
  }
}

async function handleRemoveRoster() {
  if (!props.productRowId || !roster.hasRoster) return
  busy.value = true
  try {
    await deleteRoster(props.productRowId)
    setMessage('ok', '已删除服务端名单，批量上报将改用页面内设备列表')
    roster.hasRoster = false
    roster.count = 0
    rosterPage.items = []
    rosterPage.total = 0
    await refreshPreview()
  } catch (error) {
    setMessage('error', error?.message || '删除服务端名单失败')
  } finally {
    busy.value = false
  }
}

function clearMessage() {
  message.type = ''
  message.text = ''
}

watch(
  () => [props.kind, scopeMode.value, props.productRowId, props.systemId],
  () => {
    if (isActive.value) return
    task.value = null
    clearMessage()
    schedulePreview()
  },
)

watch(
  () => [props.productRowId, props.systemId],
  () => {
    rosterPage.query = ''
    rosterPage.items = []
    rosterPage.total = 0
    rosterPage.offset = 0
    refreshRoster()
  },
)

onMounted(async () => {
  await refreshPreview()
  await refreshRoster()
  await refreshRecent()
})

onBeforeUnmount(() => {
  clearTimeout(previewTimer)
  stopPolling()
})
</script>

<template>
  <section class="panel batch-panel" aria-live="polite">
    <header class="panel-head">
      <div>
        <h2 class="panel-title">服务端批量上报</h2>
        <p class="panel-subtitle">
          由本地服务端直接分发请求，浏览器无需加载全部设备名单，可支撑百万级设备与并发上报。
        </p>
      </div>
      <span class="status-chip" :class="statusLabel.cls">{{ statusLabel.text }}</span>
    </header>

    <div class="batch-body">
      <div class="form-row">
        <label class="field">
          <span class="field-label">上报类型</span>
          <span class="static-value">{{ kindLabel }}</span>
        </label>
        <label class="field">
          <span class="field-label">设备范围</span>
          <select v-model="scopeMode" :disabled="isActive">
            <option value="product">当前产品（{{ productName || '未选择' }}）</option>
            <option value="system">当前系统全部产品（{{ systemName || '未命名系统' }}）</option>
          </select>
        </label>
        <label class="field">
          <span class="field-label">数据模式</span>
          <select v-model="mode" :disabled="isActive">
            <option value="random">每台设备重新生成随机值</option>
            <option value="fixed">使用当前表单固定值</option>
          </select>
        </label>
      </div>

      <div class="form-row">
        <label class="field field-narrow">
          <span class="field-label">并发</span>
          <select v-model.number="concurrency" :disabled="isActive">
            <option v-for="option in concurrencyOptions" :key="option" :value="option">{{ option }}</option>
          </select>
        </label>
        <label class="field field-narrow">
          <span class="field-label">每秒上限</span>
          <input v-model.number="ratePerSecond" type="number" min="0" max="2000" step="10" :disabled="isActive" />
        </label>
        <label class="field field-narrow">
          <span class="field-label">轮询间隔(秒)</span>
          <input v-model.number="repeatIntervalSeconds" type="number" min="0" max="86400" step="1" :disabled="isActive" />
        </label>
        <div class="preview-box">
          <span class="preview-line">
            <template v-if="preview.loading">正在统计目标设备…</template>
            <template v-else-if="preview.error">{{ preview.error }}</template>
            <template v-else>
              可上报设备 <strong>{{ scopeCount }}</strong> 台
              <span v-if="preview.products.length" class="preview-detail">
                · {{ preview.products.length }} 个产品
                · {{ preview.products.some((item) => item.source === 'file') ? '含服务端名单' : '页面内名单' }}
              </span>
            </template>
          </span>
          <span v-if="skippedText" class="preview-warn">{{ skippedText }}</span>
          <span class="preview-hint">每秒上限 0 表示仅受并发限制；轮询间隔大于 0 时会循环上报，平台限流时服务端会自动降速并重试。</span>
        </div>
      </div>

      <div class="actions">
        <button type="button" class="btn-primary" :disabled="busy || isActive || scopeCount === 0" @click="handleStart">
          <span v-if="busy && !isActive" class="spinner" aria-hidden="true"></span>
          开始批量上报
        </button>
        <button v-if="isRunning" type="button" class="btn" :disabled="busy" @click="handlePause">暂停</button>
        <button v-if="isPaused" type="button" class="btn" :disabled="busy" @click="handleResume">继续</button>
        <button v-if="isActive" type="button" class="btn btn-danger" :disabled="busy" @click="handleStop">停止</button>
        <a v-if="task?.id" class="btn btn-link" :href="batchReportUrl(task.id)" target="_blank" rel="noopener">
          下载结果报告
        </a>
      </div>

      <div v-if="recent && !isActive && task?.id !== recent.id" class="recent">
        <span class="recent-text">
          上次任务：{{ recent.kind === 'event' ? '事件上报' : '属性上报' }} ·
          {{ statusTextOf(recent.status) }} · 完成 {{ recent.counters?.done || 0 }} /
          {{ recent.total || '—' }} 台
        </span>
        <button type="button" class="btn btn-small" :disabled="busy" @click="handleResumeRecent">
          继续该任务
        </button>
        <button
          v-if="recent.status === 'paused'"
          type="button"
          class="btn btn-small btn-danger"
          :disabled="busy"
          @click="handleStopRecent"
        >
          停止该任务
        </button>
      </div>

      <div v-if="task" class="progress-block">
        <div class="progress-head">
          <span>
            进度 <strong>{{ task.repeatIntervalSeconds ? task.roundDone : counters.done }}</strong> /
            {{ task.total || '—' }} 台
            <template v-if="task.repeatIntervalSeconds">
              · 第 {{ task.round || 1 }} 轮（累计 {{ counters.done }}）
            </template>
          </span>
          <span class="progress-meta">
            成功 {{ counters.ok }} · 失败 {{ counters.fail }} · 跳过 {{ counters.skipped }} · 重试
            {{ counters.retries }} · 约 {{ task.rate || 0 }} 条/秒 · 用时 {{ elapsedText }}
          </span>
        </div>
        <div class="progress-track" role="progressbar" :aria-valuenow="progressPercent" aria-valuemin="0" aria-valuemax="100">
          <div class="progress-fill" :style="{ width: `${progressPercent}%` }"></div>
        </div>
        <ul v-if="task.failures?.length" class="failure-list">
          <li v-for="(item, index) in task.failures.slice(0, 5)" :key="index">
            <code>{{ item.deviceName }}</code>
            <span>{{ item.error || item.errorLabel || '上报失败' }}</span>
          </li>
        </ul>
        <p v-else-if="task.failureCount" class="failure-more">
          共 {{ task.failureCount }} 条失败明细，可下载结果报告查看。
        </p>
      </div>

      <p v-if="message.text" class="notice" :class="`is-${message.type}`">{{ message.text }}</p>

      <div class="roster">
        <div class="roster-head">
          <div class="roster-title">
            <h3>设备名单（当前产品）</h3>
            <span class="roster-badge" :class="roster.hasRoster ? 'is-file' : 'is-inline'">
              {{ roster.hasRoster ? `服务端名单 ${roster.count.toLocaleString('zh-CN')} 台` : `页面内名单 ${devices.length} 台` }}
            </span>
          </div>
          <div class="roster-actions">
            <button type="button" class="btn btn-small" :disabled="busy || !devices.length" @click="handleSyncDevices">
              同步页面设备到服务端
            </button>
            <label class="btn btn-small file-btn">
              导入名单文件
              <input ref="fileInput" type="file" accept=".txt,.csv,.ndjson" @change="handleFileChange" />
            </label>
            <button v-if="roster.hasRoster" type="button" class="btn btn-small btn-danger" :disabled="busy" @click="handleRemoveRoster">
              删除服务端名单
            </button>
          </div>
        </div>
        <p class="roster-note">
          导入支持一行一个设备名、单列 CSV 或 NDJSON，导入会覆盖该产品的服务端名单；百万级建议导入文件，而非在页面里逐条录入。
        </p>

        <div v-if="roster.hasRoster" class="roster-tools">
          <div class="roster-scope">
            <span>批量范围：</span>
            <button type="button" class="chip" :disabled="busy" @click="handleDefaults('propertySelected', true)">属性全选</button>
            <button type="button" class="chip" :disabled="busy" @click="handleDefaults('propertySelected', false)">属性全不选</button>
            <button type="button" class="chip" :disabled="busy" @click="handleDefaults('eventSelected', true)">事件全选</button>
            <button type="button" class="chip" :disabled="busy" @click="handleDefaults('eventSelected', false)">事件全不选</button>
          </div>
          <form class="roster-search" @submit.prevent="searchRoster">
            <input v-model="rosterPage.query" type="search" placeholder="搜索设备名称" />
            <button type="submit" class="btn btn-small" :disabled="rosterPage.loading">搜索</button>
          </form>
        </div>

        <div v-if="roster.hasRoster" class="roster-list">
          <div v-if="rosterPage.loading" class="roster-empty">正在读取…</div>
          <div v-else-if="!rosterPage.items.length" class="roster-empty">没有匹配的设备</div>
          <ul v-else>
            <li v-for="item in rosterPage.items" :key="item.id">
              <code>{{ item.deviceName }}</code>
              <span class="flag" :class="{ 'is-on': item.propertySelected }">属</span>
              <span class="flag" :class="{ 'is-on': item.eventSelected }">事</span>
            </li>
          </ul>
          <div class="roster-pager">
            <button type="button" class="btn btn-small" :disabled="rosterPage.offset === 0 || rosterPage.loading" @click="prevRosterPage">
              上一页
            </button>
            <span>
              {{ rosterPage.total ? rosterPage.offset + 1 : 0 }}–{{ Math.min(rosterPage.total, rosterPage.offset + rosterPage.limit) }}
              / {{ rosterPage.total }}
            </span>
            <button
              type="button"
              class="btn btn-small"
              :disabled="rosterPage.offset + rosterPage.limit >= rosterPage.total || rosterPage.loading"
              @click="nextRosterPage"
            >
              下一页
            </button>
          </div>
        </div>
        <p v-else-if="roster.error" class="notice is-error">{{ roster.error }}</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
.batch-panel {
  overflow: hidden;
}

.batch-body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 22px 20px;
}

.status-chip {
  flex: none;
  padding: 3px 10px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-soft);
  font-size: 11.5px;
  font-weight: 700;
}

.status-chip.is-running {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.status-chip.is-paused {
  border-color: #f0d7ad;
  background: var(--warn-soft);
  color: var(--warn);
}

.status-chip.is-ok {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.status-chip.is-error {
  border-color: #f4c8ce;
  background: var(--danger-soft);
  color: var(--danger);
}

.status-chip.is-stopped {
  border-color: #d9c7f0;
  background: #f4eefd;
  color: #6b3fb0;
}

.form-row {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 190px;
}

.field-narrow {
  flex: 0 0 116px;
}

.field-label {
  color: var(--ink-faint);
  font-size: 11.5px;
  font-weight: 650;
}

.field select,
.field input {
  height: 34px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
  font-size: 13px;
}

.field select:disabled,
.field input:disabled {
  background: var(--surface-muted);
  color: var(--ink-faint);
}

.static-value {
  display: flex;
  align-items: center;
  height: 34px;
  color: var(--ink);
  font-size: 13px;
  font-weight: 600;
}

.preview-box {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 260px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
}

.preview-line {
  color: var(--ink-soft);
}

.preview-line strong {
  color: var(--brand-dark);
  font-size: 14px;
}

.preview-detail,
.preview-hint {
  color: var(--ink-faint);
}

.preview-warn {
  color: var(--warn);
}

.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 34px;
  padding: 0 13px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  background: #fff;
  color: var(--ink);
  font-size: 13px;
  font-weight: 650;
  text-decoration: none;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.btn:hover:not(:disabled) {
  border-color: var(--brand);
  color: var(--brand-dark);
}

.btn:disabled {
  opacity: 0.55;
}

.btn-small {
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  font-weight: 600;
}

.btn-danger {
  border-color: #f0c3c9;
  color: var(--danger);
}

.btn-danger:hover:not(:disabled) {
  border-color: var(--danger);
  color: var(--danger);
}

.btn-link {
  border-style: dashed;
  color: var(--brand-dark);
}

.recent {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 8px 11px;
  border: 1px dashed #d9c7f0;
  border-radius: var(--radius-sm);
  background: #faf7ff;
  color: #6b3fb0;
  font-size: 12px;
}

.recent-text {
  flex: 1 1 240px;
}

.progress-block {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: var(--radius);
  background: var(--surface-muted);
}

.progress-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-size: 12.5px;
  color: var(--ink-soft);
}

.progress-meta {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 11.5px;
}

.progress-track {
  height: 8px;
  border-radius: 999px;
  background: #e4eaf4;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #2f6ff0, #38bdf8);
  transition: width 0.3s ease;
}

.failure-list {
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  color: var(--danger);
}

.failure-list li {
  display: flex;
  gap: 8px;
  min-width: 0;
}

.failure-list code {
  flex: none;
  color: var(--ink-soft);
}

.failure-list span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.failure-more {
  margin: 2px 0 0;
  color: var(--ink-faint);
  font-size: 11.5px;
}

.notice {
  margin: 0;
  padding: 8px 11px;
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  background: var(--surface-muted);
  color: var(--ink-soft);
  font-size: 12.5px;
}

.notice.is-error {
  border-color: #f4c8ce;
  background: var(--danger-soft);
  color: var(--danger);
}

.notice.is-ok {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.roster {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px dashed var(--line);
}

.roster-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.roster-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.roster-title h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
}

.roster-badge {
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--surface-muted);
  color: var(--ink-soft);
  font-size: 11px;
  font-weight: 650;
}

.roster-badge.is-file {
  border-color: #b9cdf4;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.roster-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}

.file-btn {
  position: relative;
  overflow: hidden;
}

.file-btn input {
  position: absolute;
  inset: 0;
  opacity: 0;
  cursor: pointer;
}

.roster-note {
  margin: 0;
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.55;
}

.roster-tools {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.roster-scope {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  color: var(--ink-faint);
  font-size: 11.5px;
}

.chip {
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 11.5px;
  font-weight: 600;
}

.chip:hover:not(:disabled) {
  border-color: var(--brand);
  color: var(--brand-dark);
}

.roster-search {
  display: flex;
  gap: 6px;
}

.roster-search input {
  height: 28px;
  padding: 0 9px;
  border: 1px solid var(--line-strong);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
}

.roster-list ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 4px 10px;
  max-height: 190px;
  overflow: auto;
}

.roster-list li {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
}

.roster-list code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--ink-soft);
}

.flag {
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  background: #edf1f7;
  color: #9aa7b9;
  font-size: 10px;
  font-weight: 700;
}

.flag.is-on {
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.roster-empty {
  color: var(--ink-faint);
  font-size: 12px;
}

.roster-pager {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  color: var(--ink-faint);
  font-size: 11.5px;
}

@media (max-width: 720px) {
  .batch-body {
    padding: 14px 16px 18px;
  }

  .field {
    flex: 1 1 100%;
  }
}
</style>