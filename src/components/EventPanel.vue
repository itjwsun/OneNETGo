<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { createMessageId } from '../api/onenet.js'
import { THING_MODEL_VERSION } from '../config.js'
import {
  createInitialInput,
  createRandomInput,
  getFieldDisplay,
  getFieldDomId,
  getFieldUi,
  validateFieldInput,
} from '../thingModel.js'
import FieldControl from './FieldControl.vue'
import RequestPreview from './RequestPreview.vue'
import ScheduleBox from './ScheduleBox.vue'

const props = defineProps({
  model: {
    type: Object,
    required: true,
  },
  config: {
    type: Object,
    required: true,
  },
  sending: {
    type: Boolean,
    default: false,
  },
  targetCount: {
    type: Number,
    default: 1,
  },
  schedule: {
    type: Object,
    required: true,
  },
  nowMs: {
    type: Number,
    default: 0,
  },
})

const emit = defineEmits(['send', 'start-schedule', 'stop-schedule'])

const events = computed(() => (Array.isArray(props.model?.events) ? props.model.events : []))
const selectedEventId = ref('')

watch(
  events,
  (list) => {
    if (!list.some((event) => event.identifier === selectedEventId.value)) {
      selectedEventId.value = list[0]?.identifier || ''
    }
  },
  { immediate: true, flush: 'sync' },
)

const selectedEvent = computed(
  () => events.value.find((event) => event.identifier === selectedEventId.value) || events.value[0] || null,
)
const fields = computed(() =>
  selectedEvent.value && Array.isArray(selectedEvent.value.outputData) ? selectedEvent.value.outputData : [],
)

const values = reactive({})

function initializeValues() {
  for (const key of Object.keys(values)) delete values[key]
  for (const field of fields.value) {
    values[field.identifier] = createInitialInput(field)
  }
}

watch(fields, initializeValues, { immediate: true, flush: 'sync' })

function onEventChange(event) {
  selectedEventId.value = event.target.value
}

function fillRandom() {
  for (const field of fields.value) {
    values[field.identifier] = createRandomInput(field)
  }
}

function uiOf(field) {
  return getFieldUi(field)
}

function domIdOf(field, index) {
  return getFieldDomId(field, 'event', index)
}

function displayOf(field) {
  return getFieldDisplay(field)
}

function hintOf(field) {
  return getFieldUi(field).hint
}

function eventOptionLabel(event) {
  const name = String(event?.name || '').trim()
  const identifier = String(event?.identifier || '')
  return name && name !== identifier ? `${name}（${identifier}）` : identifier
}

function buildPayload({ regenerateRandom = false } = {}) {
  const event = selectedEvent.value
  if (!event) return { payload: null, error: '当前物模型未定义事件' }

  if (regenerateRandom) fillRandom()

  const value = {}
  for (const field of fields.value) {
    const checked = validateFieldInput(field, values[field.identifier])
    if (checked.error) return { payload: null, error: checked.error }
    if (checked.empty) continue
    value[field.identifier] = checked.value
  }

  return {
    payload: {
      id: createMessageId(),
      version: THING_MODEL_VERSION,
      params: {
        [event.identifier]: { value },
      },
    },
    error: '',
  }
}

const formResult = computed(() => buildPayload())

defineExpose({ buildPayload, getEventIdentifier: () => selectedEventId.value })

const previewPayload = computed(() => formResult.value.payload)
const formError = computed(() => formResult.value.error)
const canSubmit = computed(() => !props.sending && !!previewPayload.value && props.targetCount > 0)
const submitLabel = computed(() => {
  if (props.sending) return '上报中…'
  const base = '发送事件上报'
  return props.targetCount > 1 ? `${base}（${props.targetCount} 台设备）` : base
})

function handleSubmit() {
  if (!canSubmit.value) return
  emit('send', { kind: 'event', payload: previewPayload.value })
}
</script>

<template>
  <div class="report-panel-body">
    <div class="report-grid">
      <form class="report-form" novalidate @submit.prevent="handleSubmit">
        <div class="form-heading">
          <div class="form-heading-copy">
            <h3>事件参数</h3>
            <p v-if="selectedEvent">
              按物模型 <code>{{ model.fileName || '未命名物模型' }}</code> 上报事件
              <code>{{ selectedEvent.identifier }}</code>（{{ selectedEvent.name }}），输出字段写入
              <code>value</code>。
            </p>
            <p v-else>
              按物模型 <code>{{ model.fileName || '未命名物模型' }}</code> 填写事件参数。
            </p>
          </div>
          <button type="button" class="random-btn" :disabled="!fields.length" @click="fillRandom">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2.6" fill="none" stroke="currentColor" stroke-width="1.4" />
              <circle cx="5.5" cy="5.5" r="1" fill="currentColor" />
              <circle cx="10.5" cy="10.5" r="1" fill="currentColor" />
              <circle cx="8" cy="8" r="1" fill="currentColor" />
            </svg>
            随机生成事件数据
          </button>
        </div>

        <div v-if="events.length > 1" class="field">
          <label class="field-label" for="event-selector">上报事件</label>
          <select id="event-selector" class="control" :value="selectedEventId" @change="onEventChange">
            <option v-for="event in events" :key="event.identifier" :value="event.identifier">
              {{ eventOptionLabel(event) }}
            </option>
          </select>
        </div>

        <div v-if="!events.length" class="empty-model">
          当前物模型未定义可上报的事件，请上传包含 events 的物模型文件。
        </div>
        <div v-else-if="!fields.length" class="empty-model">
          该事件未定义输出字段（outputData），上报时 value 将为空对象。
        </div>

        <template v-else>
          <div
            v-for="(field, index) in fields"
            :key="field.identifier"
            class="field"
            :data-field="field.identifier"
          >
            <label class="field-label" :for="domIdOf(field, index)">
              <template v-if="displayOf(field).name">
                {{ displayOf(field).name }} <code>{{ field.identifier }}</code>
              </template>
              <code v-else>{{ field.identifier }}</code>
              <span v-if="uiOf(field).required" class="required">*</span>
              <span v-else class="optional">可选</span>
            </label>
            <FieldControl
              :field="field"
              :model-value="values[field.identifier]"
              :input-id="domIdOf(field, index)"
              @update:model-value="values[field.identifier] = $event"
            />
            <p v-if="hintOf(field)" class="field-hint">{{ hintOf(field) }}</p>
          </div>
        </template>

        <ScheduleBox
          :schedule="schedule"
          :now-ms="nowMs"
          :sending="sending"
          :target-count="targetCount"
          :ready="!!previewPayload"
          id-prefix="event"
          note="开始后立即上报一次，之后按间隔循环；每轮重新生成随机事件内容并生成新消息 ID。"
          @start="$emit('start-schedule', $event)"
          @stop="$emit('stop-schedule')"
        />

        <p v-if="targetCount === 0" class="field-error form-error" role="alert">
          请在上方选择至少一个推送目标设备
        </p>
        <p v-if="formError" class="field-error form-error" role="alert">{{ formError }}</p>

        <div class="form-actions">
          <button class="btn-primary" type="submit" :disabled="!canSubmit">
            <span v-if="sending" class="spinner" aria-hidden="true"></span>
            {{ submitLabel }}
          </button>
          <span class="action-note">将按各目标设备分别生成实时 Token 与 Topic 并并行发送</span>
        </div>
      </form>

      <RequestPreview
        kind="event"
        :platform-name="config.label || config.name"
        :config="config"
        :payload="previewPayload"
        :error="formError"
      />
    </div>
  </div>
</template>

<style scoped>
.report-panel-body {
  padding: 22px 24px 24px;
}

.report-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.04fr) minmax(0, 0.96fr);
  gap: 24px;
  align-items: start;
}

.report-form {
  display: flex;
  flex-direction: column;
  gap: 15px;
  min-width: 0;
}

.form-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
}

.form-heading-copy {
  flex: 1 1 180px;
  min-width: 0;
}

.form-heading h3 {
  margin: 0;
  color: var(--ink);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.4;
}

.form-heading p {
  margin: 4px 0 0;
  color: var(--ink-faint);
  font-size: 12.5px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.form-heading code {
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--brand-soft);
  color: var(--brand-dark);
  font-size: 11px;
  font-weight: 600;
}

.random-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  height: 32px;
  padding: 0 11px;
  border: 1px solid #b9cdf4;
  border-radius: 9px;
  background: #fff;
  color: var(--brand-dark);
  font-size: 12px;
  font-weight: 650;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease,
    color 0.15s ease;
}

.random-btn svg {
  width: 14px;
  height: 14px;
}

.random-btn:hover:not(:disabled) {
  border-color: #9bbbf2;
  background: var(--brand-soft);
}

.random-btn:disabled {
  opacity: 0.5;
}

.empty-model {
  padding: 14px 12px;
  border: 1px dashed var(--line-strong);
  border-radius: 10px;
  background: var(--surface-muted);
  color: var(--ink-faint);
  font-size: 12.5px;
  line-height: 1.55;
}

.form-error {
  padding: 9px 11px;
  border: 1px solid #f4c8ce;
  border-radius: 9px;
  background: var(--danger-soft);
}

.form-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 9px 12px;
  padding-top: 3px;
}

.action-note {
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

@container (max-width: 640px) {
  .report-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 860px) {
  .report-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 520px) {
  .report-panel-body {
    padding: 18px 16px 20px;
  }
}
</style>
