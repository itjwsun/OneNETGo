<script setup>
import { computed, ref } from 'vue'

const props = defineProps({
  schedule: {
    type: Object,
    required: true,
  },
  nowMs: {
    type: Number,
    default: 0,
  },
  sending: {
    type: Boolean,
    default: false,
  },
  targetCount: {
    type: Number,
    default: 0,
  },
  ready: {
    type: Boolean,
    default: false,
  },
  idPrefix: {
    type: String,
    required: true,
  },
  note: {
    type: String,
    default: '',
  },
})

const emit = defineEmits(['start', 'stop'])

const INTERVAL_UNITS = [
  { value: 'sec', label: '秒', factor: 1 },
  { value: 'min', label: '分钟', factor: 60 },
  { value: 'hour', label: '小时', factor: 3600 },
]

const intervalValue = ref(10)
const intervalUnit = ref('sec')

const intervalSeconds = computed(() => {
  const value = Number(intervalValue.value)
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) return NaN
  const unit = INTERVAL_UNITS.find((item) => item.value === intervalUnit.value)
  return value * (unit?.factor || 1)
})

const intervalError = computed(() => {
  if (String(intervalValue.value ?? '').trim() === '') return '请填写定时间隔'
  const value = Number(intervalValue.value)
  if (!Number.isFinite(value) || !Number.isInteger(value) || value <= 0) {
    return '定时间隔需为正整数'
  }
  const unit = INTERVAL_UNITS.find((item) => item.value === intervalUnit.value)
  const seconds = value * (unit?.factor || 1)
  if (seconds < 1) return '定时间隔不能少于 1 秒'
  if (seconds > 86400) return '定时间隔不能超过 24 小时'
  return ''
})

const canStart = computed(
  () =>
    !props.schedule.running &&
    !props.sending &&
    props.ready &&
    props.targetCount > 0 &&
    !intervalError.value,
)

const remainingMs = computed(() => {
  if (!props.schedule.running || !props.schedule.nextAt) return 0
  return Math.max(0, props.schedule.nextAt - props.nowMs)
})

const countdownText = computed(() => formatCountdown(Math.ceil(remainingMs.value / 1000)))
const runningIntervalText = computed(() => formatSecondsText(props.schedule.intervalSec || 0))

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, totalSeconds)
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = safe % 60
  const pad = (n) => String(n).padStart(2, '0')
  if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`
  return `${pad(minutes)}:${pad(seconds)}`
}

function formatSecondsText(seconds) {
  if (seconds > 0 && seconds % 3600 === 0) return `${seconds / 3600} 小时`
  if (seconds > 0 && seconds % 60 === 0) return `${seconds / 60} 分钟`
  return `${seconds} 秒`
}

function handleToggle() {
  if (props.schedule.running) {
    emit('stop')
    return
  }
  if (!canStart.value) return
  emit('start', { intervalSeconds: intervalSeconds.value })
}
</script>

<template>
  <section class="schedule-box" :class="{ 'is-running': schedule.running }" aria-label="定时上报">
    <div class="schedule-head">
      <div class="schedule-heading">
        <h4>定时上报</h4>
        <span class="schedule-status" :class="{ 'is-running': schedule.running }">
          <span class="schedule-dot" aria-hidden="true"></span>
          {{ schedule.running ? '运行中' : '未开启' }}
        </span>
      </div>
      <span v-if="schedule.running" class="schedule-countdown" role="timer">
        下次 <strong>{{ countdownText }}</strong>
      </span>
    </div>

    <div class="schedule-controls">
      <label class="schedule-label" :for="`${idPrefix}-interval`">上报间隔</label>
      <div class="schedule-input-row">
        <span class="schedule-prefix">每</span>
        <input
          :id="`${idPrefix}-interval`"
          v-model="intervalValue"
          class="control schedule-number"
          type="number"
          min="1"
          step="1"
          inputmode="numeric"
          :disabled="schedule.running"
        />
        <select
          :id="`${idPrefix}-interval-unit`"
          v-model="intervalUnit"
          class="control schedule-unit"
          aria-label="间隔单位"
          :disabled="schedule.running"
        >
          <option v-for="unit in INTERVAL_UNITS" :key="unit.value" :value="unit.value">
            {{ unit.label }}
          </option>
        </select>
        <button
          type="button"
          class="schedule-btn"
          :class="{ 'is-stop': schedule.running }"
          :disabled="!schedule.running && !canStart"
          @click="handleToggle"
        >
          {{ schedule.running ? '停止定时' : '开始定时' }}
        </button>
      </div>
    </div>

    <p v-if="intervalError && !schedule.running" class="schedule-error" role="alert">
      {{ intervalError }}
    </p>

    <div v-if="schedule.running || schedule.executedCount > 0" class="schedule-stats">
      <span v-if="schedule.running" class="schedule-every">每 {{ runningIntervalText }}</span>
      <span>已执行 <strong>{{ schedule.executedCount }}</strong> 次</span>
      <span :class="{ 'is-warn': schedule.skippedCount > 0 }">
        跳过 <strong>{{ schedule.skippedCount }}</strong> 次
      </span>
    </div>

    <p v-if="schedule.running && schedule.lastSkipReason" class="schedule-skip" role="status">
      最近跳过：{{ schedule.lastSkipReason }}
    </p>
    <p v-else-if="!schedule.running && schedule.executedCount > 0" class="schedule-summary">
      上次定时共执行 {{ schedule.executedCount }} 次<span v-if="schedule.skippedCount > 0">，跳过 {{ schedule.skippedCount }} 次</span>，已停止。
    </p>

    <p v-if="note" class="schedule-note">{{ note }}</p>
  </section>
</template>

<style scoped>
.schedule-box {
  padding: 13px 14px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface-muted);
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.schedule-box.is-running {
  border-color: #b9d2fa;
  background: linear-gradient(160deg, #f5f9ff, #edf4ff);
}

.schedule-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 12px;
}

.schedule-heading {
  display: flex;
  align-items: center;
  gap: 8px;
}

.schedule-heading h4 {
  margin: 0;
  color: var(--ink);
  font-size: 13px;
  font-weight: 700;
  line-height: 1.4;
}

.schedule-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: #fff;
  color: var(--ink-faint);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.5;
}

.schedule-status.is-running {
  border-color: #b9e2cf;
  background: var(--ok-soft);
  color: var(--ok);
}

.schedule-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.schedule-status.is-running .schedule-dot {
  animation: schedule-pulse 1.4s ease-in-out infinite;
}

@keyframes schedule-pulse {
  50% {
    opacity: 0.35;
  }
}

.schedule-countdown {
  color: var(--ink-soft);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.schedule-countdown strong {
  color: var(--brand-dark);
  font-family: var(--mono);
  font-size: 12.5px;
}

.schedule-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
  margin-top: 10px;
}

.schedule-label {
  flex: none;
  color: var(--ink-soft);
  font-size: 12px;
  font-weight: 600;
}

.schedule-input-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1 1 250px;
  min-width: 0;
}

.schedule-prefix {
  color: var(--ink-faint);
  font-size: 12px;
}

.schedule-number {
  width: 74px;
  min-height: 36px;
  padding: 6px 8px;
  text-align: center;
  font-family: var(--mono);
  font-size: 13px;
}

.schedule-unit {
  width: 88px;
  min-height: 36px;
  padding: 6px 28px 6px 10px;
  background-position: right 9px center;
  font-size: 12.5px;
}

.schedule-btn {
  flex: none;
  height: 36px;
  padding: 0 14px;
  border: 1px solid #1a5ce0;
  border-radius: 9px;
  background: linear-gradient(135deg, #1e64e8, #1449a8);
  color: #fff;
  font-size: 12.5px;
  font-weight: 650;
  transition:
    filter 0.15s ease,
    transform 0.15s ease,
    opacity 0.15s ease;
}

.schedule-btn:hover:not(:disabled) {
  filter: brightness(1.05);
  transform: translateY(-1px);
}

.schedule-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.schedule-btn.is-stop {
  border-color: #f0c7ce;
  background: #fff;
  color: var(--danger);
}

.schedule-btn.is-stop:hover:not(:disabled) {
  background: var(--danger-soft);
  filter: none;
  transform: none;
}

.schedule-error {
  margin: 8px 0 0;
  color: var(--danger);
  font-size: 12px;
  line-height: 1.5;
}

.schedule-stats {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 9px;
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

.schedule-stats strong {
  color: var(--ink);
  font-family: var(--mono);
  font-size: 11.5px;
}

.schedule-stats .is-warn strong {
  color: var(--warn);
}

.schedule-every {
  padding: 1px 7px;
  border: 1px solid #c9d9f7;
  border-radius: 999px;
  background: #fff;
  color: var(--brand-dark);
  font-weight: 600;
}

.schedule-skip {
  margin: 6px 0 0;
  color: var(--warn);
  font-size: 11.5px;
  line-height: 1.5;
}

.schedule-summary {
  margin: 6px 0 0;
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.5;
}

.schedule-note {
  margin: 8px 0 0;
  color: var(--ink-faint);
  font-size: 11.5px;
  line-height: 1.55;
}
</style>
