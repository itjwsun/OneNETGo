<script setup>
import { computed } from 'vue'
import { CONCURRENCY_OPTIONS } from '../config.js'
import { getPlatformHost } from '../platforms.js'

const props = defineProps({
  result: {
    type: Object,
    default: null,
  },
  loading: {
    type: Boolean,
    default: false,
  },
  loadingCount: {
    type: Number,
    default: 0,
  },
  progress: {
    type: Object,
    default: null,
  },
  concurrency: {
    type: Number,
    default: 8,
  },
})

const emit = defineEmits(['abort', 'update:concurrency'])

const items = computed(() => (Array.isArray(props.result?.items) ? props.result.items : []))
const totalCount = computed(() =>
  Number.isFinite(Number(props.result?.total)) && Number(props.result?.total) > 0
    ? Number(props.result.total)
    : items.value.length,
)
const successCount = computed(() => {
  if (props.result && Number.isFinite(Number(props.result.okCount))) {
    return Number(props.result.okCount)
  }
  return items.value.filter((item) => item.result?.ok).length
})
const failCount = computed(() => Math.max(0, totalCount.value - successCount.value))
const isTruncated = computed(() => Boolean(props.result?.truncated))
const batchKey = computed(() => new Date(props.result?.at ?? 0).getTime())

const progressPercent = computed(() => {
  const total = Number(props.progress?.total) || 0
  if (!total) return 0
  const done = Math.min(total, Number(props.progress?.done) || 0)
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
})

function onConcurrencyChange(event) {
  emit('update:concurrency', Number(event.target.value))
}

const batchStatus = computed(() => {
  if (props.result?.aborted) return { text: '已取消', cls: 'is-partial' }
  const total = totalCount.value
  const ok = successCount.value
  if (total <= 1) {
    return ok === 1 ? { text: '上报成功', cls: 'is-ok' } : { text: '上报失败', cls: 'is-error' }
  }
  if (ok === total) return { text: '全部成功', cls: 'is-ok' }
  if (ok === 0) return { text: '上报失败', cls: 'is-error' }
  return { text: '部分成功', cls: 'is-partial' }
})

const formattedTime = computed(() => {
  if (!props.result?.at) return ''
  const date = new Date(props.result.at)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
})

function hasErrno(result) {
  return result && result.errno !== null && result.errno !== undefined
}

function prettyRequest(result) {
  const text = result?.request?.bodyText
  if (!text) return ''
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

function prettyResponse(result) {
  if (!result) return ''
  if (result.data !== null && typeof result.data === 'object') {
    return JSON.stringify(result.data, null, 2)
  }
  if (result.rawText) return result.rawText
  return result.failure?.message || '（空响应）'
}

function hostOf(baseUrl) {
  return getPlatformHost(baseUrl)
}

function itemTitle(item) {
  return item.deviceName || item.platformName || '未命名设备'
}

function itemContext(item) {
  const parts = []
  if (item.systemName) parts.push(item.systemName)
  const productLabel = item.productName || ''
  if (productLabel && item.productId && productLabel !== item.productId) {
    parts.push(`${productLabel}（${item.productId}）`)
  } else if (productLabel || item.productId) {
    parts.push(productLabel || item.productId)
  }
  if (item.baseUrl) parts.push(hostOf(item.baseUrl))
  return parts.join(' · ')
}

function transportNote(result) {
  if (!result?.request) return '请求未发出'
  return result.request.proxied ? '经本地代理转发' : '直连目标平台'
}
</script>

<template>
  <section class="panel response-panel" aria-live="polite">
    <header class="panel-head">
      <div>
        <h2 class="panel-title">上报结果</h2>
        <p class="panel-subtitle">受限并发推送，按目标设备展示请求与响应（明细最多 80 条）</p>
      </div>
      <div class="head-actions">
        <label class="concurrency-control" title="同时进行的请求数；过大可能触发平台限流">
          并发
          <select :value="concurrency" :disabled="loading" @change="onConcurrencyChange">
            <option v-for="option in CONCURRENCY_OPTIONS" :key="option" :value="option">
              {{ option }}
            </option>
          </select>
        </label>
        <span v-if="result && !loading" class="status-badge" :class="batchStatus.cls">
        <svg v-if="batchStatus.cls === 'is-ok'" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.5" />
          <path d="m4.8 8.2 2.2 2.2 4.3-4.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <svg v-else-if="batchStatus.cls === 'is-partial'" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.5" />
          <path d="M8 4.4v4.4M8 11.2v.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
        </svg>
        <svg v-else viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.6" fill="none" stroke="currentColor" stroke-width="1.5" />
          <path d="M8 4.6v4.2M8 11.1v.2" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
        </svg>
        {{ batchStatus.text }}
        </span>
      </div>
    </header>

    <div class="panel-body">
      <div v-if="loading" class="loading-state" role="status">
        <span class="spinner is-dark" aria-hidden="true"></span>
        <div class="loading-copy">
          <strong>
            {{ loadingCount > 1 ? `正在向 ${loadingCount} 台设备并发上报…` : '正在发送请求…' }}
          </strong>
          <p>
            已完成 {{ progress?.done || 0 }} / {{ progress?.total || loadingCount }} 台 · 并发
            {{ concurrency }} · 网络错误自动退避重试
          </p>
          <div
            class="progress-track"
            role="progressbar"
            :aria-valuenow="progressPercent"
            aria-valuemin="0"
            aria-valuemax="100"
          >
            <span class="progress-fill" :style="{ width: `${progressPercent}%` }"></span>
          </div>
        </div>
        <button type="button" class="abort-btn" @click="emit('abort')">取消发送</button>
      </div>

      <div v-else-if="!result" class="empty-state">
        <div class="empty-icon" aria-hidden="true">
          <svg viewBox="0 0 32 32">
            <rect x="4" y="6" width="24" height="20" rx="5" fill="none" stroke="currentColor" stroke-width="1.8" />
            <path d="M9.5 13.5 13 16l-3.5 2.5M15.5 19h7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </div>
        <p class="empty-title">尚未发送请求</p>
        <p class="empty-desc">
          选择推送目标设备、填写上报参数并点击发送后，这里会按目标设备展示 HTTP 状态、errno、耗时与原始响应报文。
        </p>
      </div>

      <template v-else>
        <div class="metrics">
          <span
            class="metric-chip"
            :class="successCount === totalCount ? 'is-ok' : successCount > 0 ? 'is-warn' : 'is-error'"
          >
            成功 <strong>{{ successCount }} / {{ totalCount }}</strong>
          </span>
          <span v-if="failCount > 0" class="metric-chip is-error">
            失败 <strong>{{ failCount }}</strong>
          </span>
          <span v-if="result.aborted" class="metric-chip is-warn">
            已取消 <strong>是</strong>
          </span>
          <span class="metric-chip">
            总耗时 <strong>{{ result.durationMs }} ms</strong>
          </span>
          <span class="metric-chip">
            类型 <strong>{{ result.kindLabel || '—' }}</strong>
          </span>
          <span
            v-if="result.trigger"
            class="metric-chip"
            :class="{ 'is-schedule': result.trigger === 'schedule' }"
          >
            来源 <strong>{{ result.trigger === 'schedule' ? '定时上报' : '手动发送' }}</strong>
          </span>
          <span v-if="formattedTime" class="metric-time">{{ formattedTime }}</span>
        </div>

        <p v-if="isTruncated" class="truncate-note">
          共 {{ totalCount }} 台设备，为保证界面流畅，明细仅展示前 {{ items.length }} 条（失败优先，最多 80 条）。
        </p>

        <div class="result-list">
          <article
            v-for="(item, index) in items"
            :key="`${item.platformId || item.targetId}-${batchKey}`"
            class="platform-result"
            :class="{ 'is-failed': !item.result.ok }"
          >
            <header class="platform-result-head">
              <div class="platform-result-title">
                <span class="result-index" aria-hidden="true">{{ index + 1 }}</span>
                <div class="platform-result-text">
                  <h3>{{ itemTitle(item) }}</h3>
                  <span class="result-host" :title="item.baseUrl || ''">{{ itemContext(item) }}</span>
                </div>
              </div>
              <span class="item-status" :class="item.result.ok ? 'is-ok' : 'is-error'">
                {{ item.result.ok ? '上报成功' : '上报失败' }}
              </span>
            </header>

            <div class="metrics item-metrics">
              <span class="metric-chip" :class="item.result.ok ? 'is-ok' : 'is-error'">
                errno <strong>{{ hasErrno(item.result) ? item.result.errno : '—' }}</strong>
              </span>
              <span class="metric-chip">
                HTTP <strong>{{ item.result.httpStatus ?? '—' }}</strong>
              </span>
              <span class="metric-chip">
                耗时 <strong>{{ item.result.durationMs }} ms</strong>
              </span>
            </div>

            <div v-if="!item.result.ok" class="alert-box">
              <div class="alert-heading">
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M8 2.2 14 13H2L8 2.2Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" />
                  <path d="M8 6.3v3.2M8 11.2v.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
                </svg>
                <strong>{{ item.result.errorLabel || '请求未成功' }}</strong>
                <span v-if="hasErrno(item.result)" class="alert-code">errno {{ item.result.errno }}</span>
              </div>
              <p class="alert-raw">{{ item.result.rawError || item.result.failure?.message || '未知错误' }}</p>
              <p v-if="item.result.hint" class="alert-hint">
                <strong>排查建议：</strong>{{ item.result.hint }}
              </p>
            </div>

            <details class="io-details" :open="items.length === 1 || !item.result.ok">
              <summary>
                <span class="io-summary-title">请求与响应报文</span>
                <span class="io-summary-meta">{{ transportNote(item.result) }}</span>
              </summary>
              <div class="io-grid">
                <div class="io-block">
                  <div class="io-head">
                    <span class="io-tag">REQUEST</span>
                    <span class="io-transport">
                      POST{{ item.result.request?.proxied ? ' · 本地代理' : '' }}
                    </span>
                  </div>
                  <code class="io-url">{{ item.result.request?.url || item.baseUrl || '请求未发出' }}</code>
                  <pre v-if="prettyRequest(item.result)" class="io-pre">{{ prettyRequest(item.result) }}</pre>
                </div>

                <div class="io-block">
                  <div class="io-head">
                    <span class="io-tag is-response">RESPONSE</span>
                    <span class="io-transport">HTTP {{ item.result.httpStatus ?? '—' }}</span>
                  </div>
                  <pre class="io-pre response-pre">{{ prettyResponse(item.result) }}</pre>
                </div>
              </div>
            </details>
          </article>
        </div>
      </template>
    </div>
  </section>
</template>

<style scoped>
.response-panel {
  overflow: hidden;
}

.status-badge {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 5px;
  padding: 5px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 700;
  line-height: 1.4;
}

.status-badge svg {
  width: 14px;
  height: 14px;
}

.status-badge.is-ok {
  border: 1px solid #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.status-badge.is-partial {
  border: 1px solid #efd09a;
  background: var(--warn-soft);
  color: var(--warn);
}

.status-badge.is-error {
  border: 1px solid #f2c3ca;
  background: var(--danger-soft);
  color: var(--danger);
}

.loading-state {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 4px;
}

.loading-state strong {
  display: block;
  color: var(--ink);
  font-size: 13.5px;
}

.loading-state p {
  margin: 2px 0 0;
  color: var(--ink-faint);
  font-size: 12.5px;
}

.loading-copy {
  flex: 1;
  min-width: 0;
}

.progress-track {
  height: 5px;
  margin-top: 8px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--line);
}

.progress-fill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--brand), #4f9df7);
  transition: width 0.2s ease;
}

.abort-btn {
  flex: none;
  height: 30px;
  padding: 0 12px;
  border: 1px solid #f2c3ca;
  border-radius: 9px;
  background: var(--danger-soft);
  color: var(--danger);
  font-size: 12px;
  font-weight: 700;
}

.abort-btn:hover {
  border-color: var(--danger);
}

.head-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.concurrency-control {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ink-faint);
  font-size: 11.5px;
  font-weight: 600;
}

.concurrency-control select {
  height: 27px;
  padding: 0 6px;
  border: 1px solid var(--line-strong);
  border-radius: 7px;
  background: #fff;
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11.5px;
}

.concurrency-control select:focus {
  border-color: #9bbbf2;
  outline: none;
}

.truncate-note {
  margin: 10px 0 0;
  padding: 7px 10px;
  border: 1px solid #f0d7ad;
  border-radius: 9px;
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 11.5px;
  line-height: 1.55;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 22px 16px 18px;
  text-align: center;
}

.empty-icon {
  display: grid;
  place-items: center;
  width: 52px;
  height: 52px;
  margin-bottom: 12px;
  border: 1px solid var(--line);
  border-radius: 15px;
  background: var(--surface-muted);
  color: #8195b2;
}

.empty-icon svg {
  width: 28px;
  height: 28px;
}

.empty-title {
  margin: 0;
  color: var(--ink-soft);
  font-size: 14px;
  font-weight: 700;
}

.empty-desc {
  max-width: 420px;
  margin: 5px 0 0;
  color: var(--ink-faint);
  font-size: 12.5px;
  line-height: 1.6;
}

.metrics {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}

.metric-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 9px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

.metric-chip strong {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 700;
}

.metric-chip.is-ok strong {
  color: var(--ok);
}

.metric-chip.is-warn strong {
  color: var(--warn);
}

.metric-chip.is-error strong {
  color: var(--danger);
}

.metric-chip.is-schedule {
  border-color: #c9d9f7;
  background: var(--brand-soft);
}

.metric-chip.is-schedule strong {
  color: var(--brand-dark);
}

.metric-time {
  margin-left: auto;
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 11px;
}

.result-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 14px;
}

.platform-result {
  padding: 14px 15px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: #fff;
}

.platform-result.is-failed {
  border-color: #f1cbd0;
}

.platform-result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.platform-result-title {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.result-index {
  display: grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 8px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 11px;
  font-weight: 700;
}

.platform-result.is-failed .result-index {
  background: var(--danger-soft);
  color: var(--danger);
}

.platform-result-text {
  min-width: 0;
}

.platform-result-text h3 {
  margin: 0;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.4;
  word-break: break-word;
}

.result-host {
  display: block;
  margin-top: 1px;
  color: var(--ink-faint);
  font-family: var(--sans);
  font-size: 11px;
  line-height: 1.45;
  word-break: break-word;
}

.item-status {
  flex: none;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 700;
  line-height: 1.45;
}

.item-status.is-ok {
  border: 1px solid #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.item-status.is-error {
  border: 1px solid #f2c3ca;
  background: var(--danger-soft);
  color: var(--danger);
}

.item-metrics {
  margin-top: 10px;
}

.alert-box {
  margin-top: 11px;
  padding: 12px 14px;
  border: 1px solid #f2c3ca;
  border-left: 4px solid var(--danger);
  border-radius: 11px;
  background: var(--danger-soft);
}

.alert-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  color: var(--danger);
  font-size: 13px;
  line-height: 1.45;
}

.alert-heading svg {
  flex: none;
  width: 16px;
  height: 16px;
}

.alert-code {
  padding: 1px 7px;
  border: 1px solid #efbac2;
  border-radius: 999px;
  background: #fff;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
}

.alert-raw {
  margin: 6px 0 0;
  color: #8f1f2c;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.6;
  word-break: break-word;
}

.alert-hint {
  margin: 9px 0 0;
  padding-top: 8px;
  border-top: 1px dashed #eab4bc;
  color: #7b2a34;
  font-size: 12px;
  line-height: 1.6;
}

.io-details {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--line-strong);
}

.io-details summary {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  color: var(--ink-soft);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  list-style: none;
}

.io-details summary::-webkit-details-marker {
  display: none;
}

.io-summary-title::before {
  content: '▸';
  display: inline-block;
  margin-right: 6px;
  color: var(--brand);
  transition: transform 0.15s ease;
}

.io-details[open] .io-summary-title::before {
  transform: rotate(90deg);
}

.io-summary-meta {
  margin-left: auto;
  color: var(--ink-faint);
  font-size: 11px;
  font-weight: 500;
}

.io-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 12px;
  margin-top: 12px;
}

.io-block {
  min-width: 0;
  padding: 11px 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface-muted);
}

.io-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}

.io-tag {
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.05em;
}

.io-tag.is-response {
  background: #e8f6ef;
  color: var(--ok);
}

.io-transport {
  color: var(--ink-faint);
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 600;
}

.io-url {
  display: block;
  color: #2d4a73;
  font-family: var(--mono);
  font-size: 11px;
  line-height: 1.55;
  word-break: break-all;
}

.io-pre {
  max-height: 420px;
  margin: 10px 0 0;
  padding: 11px 12px;
  overflow: auto;
  border-radius: 9px;
  background: var(--code-bg);
  color: var(--code-ink);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
  scrollbar-width: thin;
  scrollbar-color: #3a5478 transparent;
}

.response-pre {
  margin-top: 0;
  min-height: 72px;
}

@container (max-width: 640px) {
  .io-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 760px) {
  .io-grid {
    grid-template-columns: 1fr;
  }

  .metric-time {
    width: 100%;
    margin-left: 0;
  }
}
</style>
