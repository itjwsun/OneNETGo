<script setup>
import { computed } from 'vue'
import {
  formatLocalDateTime,
  getFieldSelectOptions,
  getFieldUi,
} from '../thingModel.js'

const props = defineProps({
  field: {
    type: Object,
    required: true,
  },
  modelValue: {
    type: [String, Number, Boolean],
    default: '',
  },
  inputId: {
    type: String,
    required: true,
  },
})

const emit = defineEmits(['update:modelValue'])

const ui = computed(() => getFieldUi(props.field))
const specs = computed(() => props.field?.dataType?.specs || {})
const selectOptions = computed(() => getFieldSelectOptions(props.field))
const selectedIndex = computed(() => {
  const options = selectOptions.value
  if (!options.length) return -1
  const exact = options.findIndex((option) => option.value === props.modelValue)
  if (exact >= 0) return exact
  const loose = options.findIndex((option) => String(option.value) === String(props.modelValue))
  return loose >= 0 ? loose : 0
})
const maxLength = computed(() =>
  Number.isInteger(specs.value.length) ? specs.value.length : undefined,
)
const minAttr = computed(() =>
  specs.value.min === null || specs.value.min === undefined ? undefined : specs.value.min,
)
const maxAttr = computed(() =>
  specs.value.max === null || specs.value.max === undefined ? undefined : specs.value.max,
)
const isTextarea = computed(() => ui.value.input === 'textarea' || ui.value.input === 'json')
const placeholder = computed(() => {
  if (ui.value.placeholder) return ui.value.placeholder
  return ui.value.input === 'json' ? '请输入合法 JSON' : ''
})

function onInput(event) {
  emit('update:modelValue', event.target.value)
}

function onSelectChange(event) {
  const option = selectOptions.value[Number(event.target.value)]
  if (option) emit('update:modelValue', option.value)
}

function setNow() {
  emit('update:modelValue', formatLocalDateTime(new Date()))
}
</script>

<template>
  <textarea
    v-if="isTextarea"
    :id="inputId"
    class="control field-textarea"
    :class="{ 'is-mono': ui.input === 'json' }"
    :value="modelValue"
    :rows="ui.rows"
    :maxlength="ui.input === 'textarea' ? maxLength : undefined"
    :placeholder="placeholder"
    @input="onInput"
  ></textarea>

  <select
    v-else-if="ui.input === 'select'"
    :id="inputId"
    class="control"
    :value="String(selectedIndex)"
    @change="onSelectChange"
  >
    <option v-for="(option, index) in selectOptions" :key="index" :value="String(index)">
      {{ option.label }}
    </option>
  </select>

  <div v-else-if="ui.input === 'number'" class="unit-input" :class="{ 'has-unit': ui.unit }">
    <input
      :id="inputId"
      class="control"
      type="number"
      :value="modelValue"
      :min="minAttr"
      :max="maxAttr"
      :step="ui.step"
      :inputmode="ui.kind === 'int' ? 'numeric' : 'decimal'"
      :placeholder="placeholder"
      autocomplete="off"
      @input="onInput"
    />
    <span v-if="ui.unit">{{ ui.unit }}</span>
  </div>

  <div v-else-if="ui.input === 'datetime-local'" class="now-row">
    <input
      :id="inputId"
      class="control"
      type="datetime-local"
      step="1"
      :value="modelValue"
      @input="onInput"
    />
    <button type="button" class="inline-btn" @click="setNow">当前时间</button>
  </div>

  <input
    v-else
    :id="inputId"
    class="control"
    :class="{ 'is-mono': ui.kind === 'date' }"
    type="text"
    :value="modelValue"
    :maxlength="maxLength"
    :placeholder="placeholder"
    autocomplete="off"
    :spellcheck="ui.kind === 'date' ? false : undefined"
    @input="onInput"
  />
</template>

<style scoped>
.field-textarea {
  resize: vertical;
  min-height: 88px;
}

.unit-input {
  position: relative;
}

.unit-input.has-unit .control {
  padding-right: 58px;
}

.unit-input span {
  position: absolute;
  top: 50%;
  right: 12px;
  transform: translateY(-50%);
  color: var(--ink-faint);
  font-size: 12px;
  pointer-events: none;
}

.now-row {
  display: flex;
  gap: 8px;
}

.now-row .control {
  flex: 1;
  min-width: 0;
}

.inline-btn {
  flex: none;
  height: 42px;
  padding: 0 11px;
  border: 1px solid var(--line-strong);
  border-radius: 10px;
  background: #fff;
  color: var(--brand-dark);
  font-size: 12px;
  font-weight: 600;
  transition:
    border-color 0.15s ease,
    background-color 0.15s ease;
}

.inline-btn:hover {
  border-color: #c2d5f8;
  background: var(--brand-soft);
}
</style>
