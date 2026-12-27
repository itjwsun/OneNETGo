<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { METHOD_OPTIONS } from '../config.js'

const props = defineProps({
  platformName: {
    type: String,
    default: '',
  },
  tokenInfo: {
    type: Object,
    default: null,
  },
  error: {
    type: String,
    default: '',
  },
  loading: {
    type: Boolean,
    default: false,
  },
})

defineEmits(['refresh'])

const nowSeconds = ref(Math.floor(Date.now() / 1000))
const copyState = ref('idle')
let tickTimer
let copyTimer

onMounted(() => {
  tickTimer = setInterval(() => {
    nowSeconds.value = Math.floor(Date.now() / 1000)
  }, 1000)
})

onBeforeUnmount(() => {
  clearInterval(tickTimer)
  clearTimeout(copyTimer)
})

const methodLabel = computed(() => {
  const found = METHOD_OPTIONS.find((item) => item.value === props.tokenInfo?.method)
  return found?.label || props.tokenInfo?.method || '—'
})

const remainingSeconds = computed(() => {
  if (!props.tokenInfo) return 0
  return Math.max(0, props.tokenInfo.et - nowSeconds.value)
})

const remainingText = computed(() => {
  if (!props.tokenInfo) return '—'
  const total = remainingSeconds.value
  if (total <= 0) return '已过期'
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  if (hours > 0) return `${hours} 小时 ${String(minutes).padStart(2, '0')} 分`
  if (minutes > 0) return `${minutes} 分 ${String(seconds).padStart(2, '0')} 秒`
  return `${seconds} 秒`
})

function formatDateTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function fallbackCopy(text) {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', '')
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  const succeeded = document.execCommand('copy')
  document.body.removeChild(textarea)
  if (!succeeded) throw new Error('copy failed')
}

async function copyToken() {
  if (!props.tokenInfo?.token) return
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(props.tokenInfo.token)
    } else {
      fallbackCopy(props.tokenInfo.token)
    }
    copyState.value = 'copied'
  } catch {
    try {
      fallbackCopy(props.tokenInfo.token)
      copyState.value = 'copied'
    } catch {
      copyState.value = 'failed'
    }
  }
  clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copyState.value = 'idle'
  }, 1800)
}
</script>

<template>
  <section class="panel token-panel">
    <header class="panel-head">
      <div>
        <h2 class="panel-title">鉴权 Token</h2>
        <p class="panel-subtitle">
          {{ platformName || '未命名设备' }} · 2018-10-31 版本算法在浏览器本地生成
        </p>
      </div>
      <button
        type="button"
        class="refresh-btn"
        :disabled="loading"
        @click="$emit('refresh')"
      >
        <svg :class="{ spinning: loading }" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M13.2 6.1A5.5 5.5 0 1 0 13.6 9"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
          />
          <path
            d="M13.4 2.9v3.4H10"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
        重新生成
      </button>
    </header>

    <div class="panel-body">
      <div v-if="error" class="error-box" role="alert">
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="6.4" fill="none" stroke="currentColor" stroke-width="1.4" />
          <path d="M8 4.7v4.1M8 11.1v.2" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
        </svg>
        <div>
          <strong>Token 生成失败</strong>
          <p>{{ error }}</p>
        </div>
      </div>

      <template v-else-if="tokenInfo">
        <div class="token-toolbar">
          <span class="token-caption">请求头 <code>token</code> 的值</span>
          <button type="button" class="copy-btn" @click="copyToken">
            <svg v-if="copyState !== 'copied'" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="5.2" y="5.2" width="7.4" height="8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4" />
              <path d="M10.8 5V4.2c0-.8-.6-1.4-1.4-1.4H4.8c-.8 0-1.4.6-1.4 1.4v5.2c0 .8.6 1.4 1.4 1.4h.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
            </svg>
            <svg v-else viewBox="0 0 16 16" aria-hidden="true">
              <path d="m3.4 8.4 3 3 6.2-6.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
            {{ copyState === 'copied' ? '已复制' : copyState === 'failed' ? '复制失败' : '复制 Token' }}
          </button>
        </div>

        <div class="token-box">
          <code class="token-value">{{ tokenInfo.token }}</code>
        </div>

        <dl class="token-meta">
          <div>
            <dt>签名算法</dt>
            <dd>{{ methodLabel }} <code>{{ tokenInfo.method }}</code></dd>
          </div>
          <div>
            <dt>剩余有效期</dt>
            <dd :class="{ 'is-expired': remainingSeconds <= 0 }">{{ remainingText }}</dd>
          </div>
          <div class="meta-wide">
            <dt>过期时间</dt>
            <dd>{{ formatDateTime(tokenInfo.expiresAt) }} <code>et={{ tokenInfo.et }}</code></dd>
          </div>
        </dl>

        <details class="calc-details">
          <summary>查看签名计算过程</summary>
          <div class="calc-body">
            <div class="calc-item">
              <span class="calc-label">资源 res</span>
              <code class="calc-code">{{ tokenInfo.res }}</code>
            </div>
            <div class="calc-item">
              <span class="calc-label">签名原文 StringForSignature</span>
              <pre class="calc-pre">{{ tokenInfo.stringForSignature }}</pre>
            </div>
            <div class="calc-item">
              <span class="calc-label">签名结果 sign（Base64）</span>
              <code class="calc-code">{{ tokenInfo.sign }}</code>
            </div>
          </div>
        </details>
      </template>

      <div v-else class="token-skeleton" aria-hidden="true">
        <span></span>
        <span></span>
        <span></span>
      </div>
    </div>
  </section>
</template>

<style scoped>
.token-panel {
  overflow: hidden;
}

.refresh-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
  color: var(--ink-soft);
  font-size: 12.5px;
  font-weight: 600;
  transition:
    border-color 0.15s ease,
    color 0.15s ease,
    background-color 0.15s ease;
}

.refresh-btn:hover:not(:disabled) {
  border-color: #c2d5f8;
  background: var(--brand-soft);
  color: var(--brand-dark);
}

.refresh-btn:disabled {
  opacity: 0.65;
}

.refresh-btn svg {
  width: 14px;
  height: 14px;
}

.refresh-btn svg.spinning {
  animation: spin 0.8s linear infinite;
}

.error-box {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 12px 13px;
  border: 1px solid #f4c8ce;
  border-radius: 11px;
  background: var(--danger-soft);
  color: var(--danger);
}

.error-box svg {
  flex: none;
  width: 17px;
  height: 17px;
  margin-top: 2px;
}

.error-box strong {
  display: block;
  font-size: 13px;
  line-height: 1.45;
}

.error-box p {
  margin: 3px 0 0;
  color: #9d2431;
  font-size: 12.5px;
  line-height: 1.55;
  word-break: break-word;
}

.token-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.token-caption {
  color: var(--ink-faint);
  font-size: 12px;
}

.token-caption code {
  color: var(--ink-soft);
  font-size: 11.5px;
  font-weight: 600;
}

.copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 7px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
  transition: background-color 0.15s ease;
}

.copy-btn:hover {
  background: var(--brand-soft);
}

.copy-btn svg {
  width: 13px;
  height: 13px;
}

.token-box {
  padding: 13px 14px;
  border: 1px solid #c9daf8;
  border-radius: 11px;
  background: linear-gradient(160deg, #f5f9ff, #edf4ff);
}

.token-value {
  display: block;
  color: #153a78;
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.65;
  word-break: break-all;
}

.token-meta {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  margin: 13px 0 0;
}

.token-meta > div {
  padding: 10px 11px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-muted);
}

.token-meta .meta-wide {
  grid-column: 1 / -1;
}

.token-meta dt {
  margin-bottom: 2px;
  color: var(--ink-faint);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.token-meta dd {
  margin: 0;
  color: var(--ink);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
}

.token-meta dd code {
  color: var(--ink-soft);
  font-size: 11px;
  font-weight: 500;
}

.token-meta dd.is-expired {
  color: var(--danger);
}

.calc-details {
  margin-top: 12px;
  border-top: 1px dashed var(--line-strong);
  padding-top: 11px;
}

.calc-details summary {
  width: fit-content;
  color: var(--ink-soft);
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  user-select: none;
  list-style: none;
}

.calc-details summary::-webkit-details-marker {
  display: none;
}

.calc-details summary::before {
  content: '▸';
  display: inline-block;
  margin-right: 6px;
  color: var(--brand);
  transition: transform 0.15s ease;
}

.calc-details[open] summary::before {
  transform: rotate(90deg);
}

.calc-body {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 11px;
}

.calc-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.calc-label {
  color: var(--ink-faint);
  font-size: 11px;
  font-weight: 600;
}

.calc-code,
.calc-pre {
  margin: 0;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--surface-muted);
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.6;
  word-break: break-all;
  white-space: pre-wrap;
}

.token-skeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.token-skeleton span {
  display: block;
  height: 14px;
  border-radius: 6px;
  background: linear-gradient(90deg, #eef2f8 25%, #f7f9fc 50%, #eef2f8 75%);
  background-size: 200% 100%;
  animation: shimmer 1.2s linear infinite;
}

.token-skeleton span:nth-child(1) {
  width: 42%;
}

.token-skeleton span:nth-child(2) {
  height: 68px;
}

.token-skeleton span:nth-child(3) {
  width: 78%;
}

@keyframes shimmer {
  to {
    background-position: -200% 0;
  }
}
</style>
