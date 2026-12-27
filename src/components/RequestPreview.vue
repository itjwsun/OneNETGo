<script setup>
import { computed } from 'vue'
import { buildReportUrl, getReportPath } from '../api/onenet.js'

const props = defineProps({
  kind: {
    type: String,
    required: true,
  },
  platformName: {
    type: String,
    default: '',
  },
  config: {
    type: Object,
    required: true,
  },
  payload: {
    type: Object,
    default: null,
  },
  error: {
    type: String,
    default: '',
  },
})

const endpointPath = computed(() => getReportPath(props.kind))

const previewUrl = computed(() => {
  try {
    return buildReportUrl({
      baseUrl: props.config.baseUrl,
      productId: props.config.productId,
      deviceName: props.config.deviceName,
      kind: props.kind,
    })
  } catch {
    return ''
  }
})

const urlError = computed(() => {
  if (!String(props.config?.baseUrl ?? '').trim()) return '请先填写系统接口地址'
  if (!String(props.config?.productId ?? '').trim()) return '请先填写产品 ID'
  if (!String(props.config?.deviceName ?? '').trim()) return '请先填写设备名称'
  return '请检查当前系统与产品的接口配置是否有效'
})

const bodyText = computed(() => (props.payload ? JSON.stringify(props.payload, null, 2) : ''))
</script>

<template>
  <aside class="preview-pane" aria-label="请求预览">
    <div class="preview-top">
      <div class="preview-title-row">
        <h3 class="preview-title">请求预览</h3>
        <span class="preview-scope" :title="config.baseUrl || ''">{{ platformName || '未命名设备' }}</span>
      </div>
      <span class="live-note">发送时自动附带实时 Token</span>
    </div>

    <div class="endpoint-row">
      <span class="method-badge">POST</span>
      <code class="endpoint-path">{{ endpointPath }}</code>
    </div>

    <div class="preview-section">
      <span class="preview-label">请求 URL</span>
      <code v-if="previewUrl" class="url-box">{{ previewUrl }}</code>
      <span v-else class="url-box is-empty">{{ urlError }}</span>
    </div>

    <div class="preview-section">
      <span class="preview-label">请求头</span>
      <div class="header-table">
        <div class="header-row">
          <code>Content-Type</code>
          <span>application/json</span>
        </div>
        <div class="header-row">
          <code>token</code>
          <span class="token-placeholder">&lt;实时生成的鉴权 Token&gt;</span>
        </div>
      </div>
    </div>

    <div class="preview-section">
      <span class="preview-label">请求体 JSON</span>
      <pre v-if="payload" class="json-box">{{ bodyText }}</pre>
      <div v-else class="preview-error">{{ error || '请先完善左侧表单参数' }}</div>
    </div>
  </aside>
</template>

<style scoped>
.preview-pane {
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: #f6f8fc;
}

.preview-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.preview-title-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.preview-title {
  margin: 0;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 700;
}

.preview-scope {
  max-width: 150px;
  padding: 1px 7px;
  overflow: hidden;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.55;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.live-note {
  color: var(--ink-faint);
  font-size: 11.5px;
}

.endpoint-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}

.method-badge {
  flex: none;
  padding: 2px 7px;
  border: 1px solid #c5d9f9;
  border-radius: 6px;
  background: #e9f1ff;
  color: #1447a6;
  font-family: var(--mono);
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.endpoint-path {
  color: var(--ink-soft);
  font-family: var(--mono);
  font-size: 12px;
  font-weight: 600;
  word-break: break-all;
}

.preview-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 14px;
}

.preview-label {
  color: var(--ink-faint);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
}

.url-box {
  display: block;
  padding: 9px 10px;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
  color: #26466f;
  font-family: var(--mono);
  font-size: 11.5px;
  line-height: 1.55;
  word-break: break-all;
}

.url-box.is-empty {
  color: var(--ink-faint);
  font-family: var(--sans);
  font-size: 12px;
}

.header-table {
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 9px;
  background: #fff;
}

.header-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 10px;
  font-size: 11.5px;
  line-height: 1.5;
}

.header-row + .header-row {
  border-top: 1px solid var(--line);
}

.header-row code {
  flex: none;
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 11.5px;
  font-weight: 600;
}

.header-row span {
  color: var(--ink-soft);
  text-align: right;
  word-break: break-all;
}

.header-row .token-placeholder {
  color: var(--ink-faint);
  font-style: italic;
}

.json-box {
  max-height: 420px;
  margin: 0;
  padding: 13px 14px;
  overflow: auto;
  border-radius: 10px;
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

.preview-error {
  padding: 11px 12px;
  border: 1px solid #f2d2a6;
  border-radius: 9px;
  background: var(--warn-soft);
  color: var(--warn);
  font-size: 12px;
  line-height: 1.55;
}
</style>
