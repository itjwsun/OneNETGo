import { DEFAULT_CONFIG } from './config.js'

const INTEGER_TYPES = new Set([
  'int',
  'int8',
  'int16',
  'int32',
  'int64',
  'integer',
  'uint8',
  'uint16',
  'uint32',
  'uint64',
  'long',
  'short',
  'byte',
])

const FLOAT_TYPES = new Set(['float', 'double', 'number', 'decimal'])

function toText(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function typeKindOf(type) {
  const text = toText(type).toLowerCase()
  if (INTEGER_TYPES.has(text)) return 'int'
  if (FLOAT_TYPES.has(text)) return 'float'
  if (text === 'string' || text === 'text') return 'string'
  if (text === 'bool' || text === 'boolean') return 'bool'
  if (text === 'enum') return 'enum'
  if (text === 'date' || text === 'datetime' || text === 'timestamp') return 'date'
  if (text === 'struct' || text === 'object') return 'struct'
  if (text === 'array') return 'array'
  return 'json'
}

function parseSpecNumber(raw, label) {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) throw new Error(`${label} 必须是有效数字`)
    return raw
  }
  const text = String(raw).trim()
  if (!text) return null
  const value = Number(text)
  if (!Number.isFinite(value)) throw new Error(`${label} 必须是有效数字`)
  return value
}

function normalizeSpecs(rawSpecs, identifier, type) {
  const kind = typeKindOf(type)
  const source = isPlainObject(rawSpecs) ? rawSpecs : {}
  const specs = { unit: '', min: null, max: null, step: null, length: null, options: null }
  const unit = toText(source.unit)
  if (unit) specs.unit = unit

  if (kind === 'int' || kind === 'float') {
    specs.min = parseSpecNumber(source.min, `字段 ${identifier} 的 specs.min`)
    specs.max = parseSpecNumber(source.max, `字段 ${identifier} 的 specs.max`)
    specs.step = parseSpecNumber(source.step, `字段 ${identifier} 的 specs.step`)
    if (specs.min !== null && specs.max !== null && specs.min > specs.max) {
      throw new Error(`字段 ${identifier} 的 specs.min 不能大于 specs.max`)
    }
    if (specs.step !== null && specs.step <= 0) {
      throw new Error(`字段 ${identifier} 的 specs.step 必须大于 0`)
    }
  } else if (kind === 'string') {
    const length = parseSpecNumber(source.length, `字段 ${identifier} 的 specs.length`)
    if (length !== null) {
      if (!Number.isInteger(length) || length <= 0) {
        throw new Error(`字段 ${identifier} 的 specs.length 必须为正整数`)
      }
      specs.length = length
    }
  } else if (kind === 'enum') {
    const options = []
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue
      const numericKey = /^-?\d+(\.\d+)?$/.test(key)
      options.push({
        value: numericKey ? Number(key) : key,
        label: value === null ? key : String(value),
      })
    }
    if (!options.length) throw new Error(`字段 ${identifier} 为 enum 类型但未定义枚举选项`)
    specs.options = options
  }

  return specs
}

function normalizeField(raw, context) {
  if (!isPlainObject(raw)) throw new Error(`${context} 中存在无效的字段定义`)
  const identifier = toText(raw.identifier)
  if (!identifier) throw new Error(`${context} 中存在缺少 identifier 的字段`)
  if (!isPlainObject(raw.dataType)) throw new Error(`字段 ${identifier} 缺少 dataType`)
  const type = toText(raw.dataType.type).toLowerCase()
  if (!type) throw new Error(`字段 ${identifier} 缺少 dataType.type`)

  return {
    identifier,
    name: toText(raw.name) || identifier,
    desc: raw.desc === null || raw.desc === undefined ? '' : String(raw.desc),
    dataType: {
      type,
      specs: normalizeSpecs(raw.dataType.specs, identifier, type),
    },
  }
}

export function normalizeThingModel(raw) {
  if (!isPlainObject(raw)) throw new Error('物模型文件内容必须是 JSON 对象')

  const rawProperties = raw.properties
  const rawEvents = raw.events
  if (rawProperties !== undefined && rawProperties !== null && !Array.isArray(rawProperties)) {
    throw new Error('物模型文件中 properties 必须是数组')
  }
  if (rawEvents !== undefined && rawEvents !== null && !Array.isArray(rawEvents)) {
    throw new Error('物模型文件中 events 必须是数组')
  }

  const properties = []
  const propertyIds = new Set()
  for (const item of rawProperties || []) {
    const field = normalizeField(item, 'properties')
    if (propertyIds.has(field.identifier)) {
      throw new Error(`属性标识符重复：${field.identifier}`)
    }
    propertyIds.add(field.identifier)
    properties.push(field)
  }

  const events = []
  const eventIds = new Set()
  for (const item of rawEvents || []) {
    if (!isPlainObject(item)) throw new Error('events 中存在无效的事件定义')
    const identifier = toText(item.identifier)
    if (!identifier) throw new Error('事件定义缺少 identifier')
    if (eventIds.has(identifier)) throw new Error(`事件标识符重复：${identifier}`)
    eventIds.add(identifier)

    const rawOutputs = item.outputData
    if (rawOutputs !== undefined && rawOutputs !== null && !Array.isArray(rawOutputs)) {
      throw new Error(`事件 ${identifier} 的 outputData 必须是数组`)
    }
    const outputData = []
    const outputIds = new Set()
    for (const outputItem of rawOutputs || []) {
      const field = normalizeField(outputItem, `事件 ${identifier} 的 outputData`)
      if (outputIds.has(field.identifier)) {
        throw new Error(`事件 ${identifier} 的输出字段重复：${field.identifier}`)
      }
      outputIds.add(field.identifier)
      outputData.push(field)
    }

    events.push({
      identifier,
      name: toText(item.name) || identifier,
      desc: item.desc === null || item.desc === undefined ? '' : String(item.desc),
      eventType: toText(item.eventType),
      outputData,
    })
  }

  if (!properties.length && !events.length) {
    throw new Error('物模型文件中未定义任何属性或事件')
  }

  return { fileName: '', source: 'uploaded', properties, events }
}

export function parseThingModelJson(text, fileName = '') {
  let parsed
  try {
    parsed = JSON.parse(String(text ?? '').replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('物模型文件不是合法的 JSON')
  }
  const model = normalizeThingModel(parsed)
  return {
    ...model,
    fileName: toText(fileName) || '未命名物模型.json',
    source: 'uploaded',
  }
}

export function normalizeUploadedThingModel(raw) {
  if (!isPlainObject(raw)) return null
  try {
    const model = normalizeThingModel(raw)
    return {
      ...model,
      fileName: toText(raw.fileName) || '未命名物模型.json',
      source: 'uploaded',
    }
  } catch {
    return null
  }
}

function makeSpecs(overrides = {}) {
  return { unit: '', min: null, max: null, step: null, length: null, options: null, ...overrides }
}

function makeBuiltinField(identifier, name, type, specs, ui) {
  return {
    identifier,
    name,
    desc: '',
    dataType: { type, specs: makeSpecs(specs) },
    ui,
  }
}

export const BUILTIN_THING_MODEL = {
  fileName: '文档示例物模型',
  source: 'builtin',
  properties: [
    makeBuiltinField(
      'STCD',
      '测站编码',
      'string',
      { length: 256 },
      {
        domId: 'prop-stcd',
        required: true,
        input: 'text',
        placeholder: '请输入测站编码',
        hint: '字符串，最长 256 位；文档示例使用设备名称作为测站编码。',
        defaultValue: DEFAULT_CONFIG.deviceName,
        random: { mode: 'station' },
      },
    ),
    makeBuiltinField(
      'PH',
      'pH 值',
      'float',
      { min: 0, max: 9999, step: 0.01, unit: 'pH' },
      {
        domId: 'prop-ph',
        required: false,
        input: 'number',
        placeholder: '如 7.0',
        hint: 'double(N4.2)，0 ~ 9999，步长 0.01',
        defaultValue: '7.0',
        random: { min: 0, max: 14, precision: 2 },
      },
    ),
    makeBuiltinField(
      'CODMN',
      '高锰酸盐指数',
      'float',
      { min: 0, max: 999999, step: 0.1, unit: 'mg/L' },
      {
        domId: 'prop-codmn',
        required: false,
        input: 'number',
        placeholder: '如 9.56',
        hint: 'double(N6.1)，0 ~ 999999，步长 0.1',
        defaultValue: '9.56',
        random: { min: 0, max: 20, precision: 2 },
      },
    ),
    makeBuiltinField(
      'TM',
      '采样时间',
      'date',
      {},
      {
        domId: 'prop-tm',
        required: true,
        input: 'datetime-local',
        hint: '精确到秒，上报时转换为 Unix 秒级时间戳：',
        defaultValue: '@now-local',
        valueFormat: 'unix-seconds',
        random: { mode: 'now-local' },
      },
    ),
  ],
  events: [
    {
      identifier: 'content',
      name: '告警',
      desc: '',
      eventType: 'alert',
      outputData: [
        makeBuiltinField(
          'alarmId',
          '事件标识',
          'int32',
          { min: -9999, max: 999999999 },
          {
            domId: 'event-alarm-id',
            required: true,
            input: 'number',
            placeholder: '如 123',
            hint: '整数，用于标识一条告警事件。',
            defaultValue: '123',
            random: { min: 1, max: 9999 },
          },
        ),
        makeBuiltinField(
          'level',
          '告警级别',
          'int32',
          { min: 1, max: 4 },
          {
            domId: 'event-level',
            required: true,
            input: 'select',
            options: [
              { value: 1, label: '1 · 提示' },
              { value: 2, label: '2 · 一般' },
              { value: 3, label: '3 · 严重' },
              { value: 4, label: '4 · 紧急' },
            ],
            hint: '1 提示 · 2 一般 · 3 严重 · 4 紧急',
            defaultValue: 1,
          },
        ),
        makeBuiltinField(
          'alarmName',
          '告警名称',
          'string',
          { length: 256 },
          {
            domId: 'event-name',
            required: true,
            input: 'text',
            placeholder: '如 水位过高',
            hint: '',
            defaultValue: '水位过高',
            random: { mode: 'alarm-name' },
          },
        ),
        makeBuiltinField(
          'alarmText',
          '告警内容',
          'string',
          { length: 256 },
          {
            domId: 'event-text',
            required: true,
            input: 'textarea',
            rows: 3,
            placeholder: '如 超限10',
            hint: '描述告警的补充信息，将随事件一并上报。',
            defaultValue: '超限10',
            random: { mode: 'alarm-text' },
          },
        ),
      ],
    },
  ],
}

export function getEffectiveThingModel(platform) {
  if (isPlainObject(platform?.thingModel)) return platform.thingModel
  return BUILTIN_THING_MODEL
}

export function getModelStats(model) {
  const properties = Array.isArray(model?.properties) ? model.properties : []
  const events = Array.isArray(model?.events) ? model.events : []
  return {
    propertyCount: properties.length,
    eventCount: events.length,
    outputCount: events.reduce(
      (sum, event) => sum + (Array.isArray(event?.outputData) ? event.outputData.length : 0),
      0,
    ),
  }
}

function fieldSignature(field) {
  const specs = field?.dataType?.specs || {}
  return [
    field?.identifier,
    toText(field?.dataType?.type).toLowerCase(),
    specs.min ?? null,
    specs.max ?? null,
    specs.step ?? null,
    specs.length ?? null,
    Array.isArray(specs.options) ? specs.options.map((option) => [option.value, option.label]) : null,
  ]
}

export function getModelSignature(model) {
  const properties = (Array.isArray(model?.properties) ? model.properties : []).map(fieldSignature)
  const events = (Array.isArray(model?.events) ? model.events : []).map((event) => ({
    identifier: event?.identifier,
    outputData: (Array.isArray(event?.outputData) ? event.outputData : []).map(fieldSignature),
  }))
  return JSON.stringify({ properties, events })
}

function normalizeOptionList(options) {
  if (!Array.isArray(options)) return []
  return options.map((option) => {
    if (isPlainObject(option)) {
      const value = option.value
      const label = option.label === undefined || option.label === null ? String(value) : String(option.label)
      return { value, label }
    }
    return { value: option, label: String(option) }
  })
}

export function getFieldKind(field) {
  return typeKindOf(field?.dataType?.type)
}

function formatRangeText(specs) {
  const hasMin = specs.min !== null && specs.min !== undefined
  const hasMax = specs.max !== null && specs.max !== undefined
  if (hasMin && hasMax) return `${specs.min} ~ ${specs.max}`
  if (hasMin) return `不小于 ${specs.min}`
  if (hasMax) return `不大于 ${specs.max}`
  return ''
}

function defaultHintFor(field, kind, specs) {
  const parts = []
  if (field.desc) parts.push(String(field.desc).trim())
  const type = toText(field.dataType?.type)
  let specText = ''

  if (kind === 'int' || kind === 'float') {
    const range = formatRangeText(specs)
    specText = range ? `${type}，范围 ${range}` : type
    if (specs.step !== null && specs.step !== undefined) specText += `，步长 ${specs.step}`
    if (specs.unit) specText += `，单位 ${specs.unit}`
  } else if (kind === 'string') {
    specText = specs.length ? `string，最长 ${specs.length} 个字符` : 'string'
  } else if (kind === 'enum') {
    const labels = normalizeOptionList(specs.options).map((option) => option.label)
    specText = labels.length ? `enum，可选值：${labels.join(' / ')}` : 'enum'
  } else if (kind === 'bool') {
    specText = 'bool，true 或 false'
  } else if (kind === 'date') {
    specText = 'date，Unix 毫秒时间戳'
  } else if (kind === 'struct') {
    specText = 'struct，JSON 对象'
  } else if (kind === 'array') {
    specText = 'array，JSON 数组'
  } else {
    specText = toText(field.dataType?.type) || 'JSON 值'
  }

  if (specText) parts.push(specText)
  return parts.filter(Boolean).join('；')
}

export function getFieldUi(field) {
  const specs = field?.dataType?.specs || {}
  const kind = getFieldKind(field)
  const source = isPlainObject(field?.ui) ? field.ui : {}

  let input = source.input
  if (!input) {
    if (kind === 'int' || kind === 'float') input = 'number'
    else if (kind === 'bool' || kind === 'enum') input = 'select'
    else if (kind === 'struct' || kind === 'array' || kind === 'json') input = 'json'
    else input = 'text'
  }

  let options = []
  if (source.options !== undefined) options = normalizeOptionList(source.options)
  else if (kind === 'enum') options = normalizeOptionList(specs.options)

  const hasDefault = Object.prototype.hasOwnProperty.call(source, 'defaultValue')
  const defaultStep = kind === 'int' ? specs.step ?? 1 : specs.step ?? 'any'

  return {
    kind,
    input,
    domId: toText(source.domId),
    required: source.required !== false,
    placeholder: source.placeholder === undefined || source.placeholder === null ? '' : String(source.placeholder),
    hint: source.hint !== undefined ? String(source.hint) : defaultHintFor(field, kind, specs),
    unit: source.unit !== undefined && source.unit !== null ? String(source.unit) : specs.unit || '',
    step: source.step !== undefined && source.step !== null ? source.step : defaultStep,
    rows: Number.isInteger(source.rows) && source.rows > 0 ? source.rows : 3,
    options,
    hasDefault,
    defaultValue: source.defaultValue,
    random: isPlainObject(source.random) ? source.random : null,
    valueFormat:
      toText(source.valueFormat) ||
      (kind === 'date' && input === 'datetime-local' ? 'unix-seconds' : ''),
  }
}

export function getFieldSelectOptions(field) {
  const ui = getFieldUi(field)
  if (ui.input !== 'select') return []
  if (ui.kind === 'bool') {
    return ui.options.length
      ? ui.options
      : [
          { value: true, label: 'true' },
          { value: false, label: 'false' },
        ]
  }
  return ui.options
}

export function getFieldDomId(field, prefix, index = 0) {
  const ui = getFieldUi(field)
  if (ui.domId) return ui.domId
  const identifier = toText(field?.identifier) || `field-${index}`
  return `${prefix}-${identifier.replace(/[^A-Za-z0-9_-]/g, '-')}`
}

export function getFieldDisplay(field) {
  const name = toText(field?.name)
  const identifier = toText(field?.identifier)
  return {
    name: name && name !== identifier ? name : '',
    identifier,
  }
}

export function getFieldLabel(field) {
  const name = toText(field?.name)
  const identifier = toText(field?.identifier)
  if (name && identifier && name !== identifier) return `${name} ${identifier}`
  return name || identifier || '字段'
}

export function formatLocalDateTime(date) {
  const value = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(value.getTime())) return ''
  const pad = (number) => String(number).padStart(2, '0')
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
}

function randomUnit(random) {
  const value = typeof random === 'function' ? Number(random()) : Math.random()
  if (!Number.isFinite(value)) return Math.random()
  return Math.min(0.999999999, Math.max(0, value))
}

function randomIntBetween(min, max, random) {
  const low = Math.ceil(min)
  const high = Math.floor(max)
  if (high <= low) return low
  return low + Math.floor(randomUnit(random) * (high - low + 1))
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'

function randomCode(length, random) {
  let result = ''
  for (let index = 0; index < length; index += 1) {
    result += CODE_ALPHABET[Math.floor(randomUnit(random) * CODE_ALPHABET.length)]
  }
  return result
}

function decimalsOf(value) {
  if (!Number.isFinite(value)) return 0
  const text = String(value)
  if (/e-/i.test(text)) {
    const [base, exponent] = text.toLowerCase().split('e-')
    return (base.split('.')[1]?.length || 0) + Number(exponent)
  }
  const dotIndex = text.indexOf('.')
  return dotIndex >= 0 ? text.length - dotIndex - 1 : 0
}

function roundTo(value, decimals) {
  const digits = Math.min(10, Math.max(0, Math.floor(decimals)))
  const factor = 10 ** digits
  return Math.round((value + Number.EPSILON) * factor) / factor
}

function createRandomNumberInput(field, ui, random) {
  const specs = field?.dataType?.specs || {}
  const hint = ui.random || {}
  const isInt = ui.kind === 'int'
  const specMin = Number.isFinite(specs.min) ? specs.min : null
  const specMax = Number.isFinite(specs.max) ? specs.max : null

  let min = specMin ?? (Number.isFinite(hint.min) ? hint.min : 0)
  let max = specMax ?? (Number.isFinite(hint.max) ? hint.max : 1000)
  if (Number.isFinite(hint.min)) min = Math.max(min, hint.min)
  if (Number.isFinite(hint.max)) max = Math.min(max, hint.max)
  if (min > max) {
    min = specMin ?? 0
    max = specMax ?? 1000
  }

  if (isInt) {
    const low = Math.ceil(min)
    const high = Math.floor(max)
    if (Number.isInteger(specs.step) && specs.step > 1) {
      const base = specMin ?? 0
      const startIndex = Math.ceil((low - base) / specs.step)
      const endIndex = Math.floor((high - base) / specs.step)
      if (startIndex <= endIndex) {
        const value = base + randomIntBetween(startIndex, endIndex, random) * specs.step
        return String(value)
      }
    }
    return String(randomIntBetween(low, high, random))
  }

  const step = Number.isFinite(specs.step) && specs.step > 0 ? specs.step : null
  const explicitPrecision = Number.isFinite(hint.precision)
    ? Math.min(8, Math.max(0, Math.floor(hint.precision)))
    : null

  let value
  if (step && explicitPrecision === null) {
    const base = specMin ?? 0
    const startIndex = Math.ceil((min - base) / step - 1e-9)
    const endIndex = Math.floor((max - base) / step + 1e-9)
    if (startIndex <= endIndex) {
      const index = randomIntBetween(startIndex, endIndex, random)
      const decimals = Math.max(decimalsOf(step), decimalsOf(base))
      value = roundTo(base + index * step, decimals)
    }
  }
  if (value === undefined) {
    const decimals = explicitPrecision ?? Math.max(2, step ? decimalsOf(step) : 0)
    value = roundTo(min + randomUnit(random) * (max - min), decimals)
  }
  if (specMin !== null && value < specMin) value = specMin
  if (specMax !== null && value > specMax) value = specMax
  if (Object.is(value, -0)) value = 0
  return String(value)
}

function createRandomStringInput(field, ui, random) {
  const specs = field?.dataType?.specs || {}
  const mode = ui.random?.mode
  const maxLength = Number.isInteger(specs.length) && specs.length > 0 ? specs.length : 64
  let value

  if (mode === 'station') {
    value = `ST${randomIntBetween(100000, 999999, random)}${randomCode(12, random)}`
  } else if (mode === 'alarm-name') {
    value = `告警-${randomCode(4, random)}`
  } else if (mode === 'alarm-text') {
    value = `随机告警内容 ${randomCode(6, random)}`
  } else {
    const prefix = toText(ui.random?.prefix)
    const targetLength = Math.max(
      prefix.length,
      Math.min(maxLength, Math.max(4, 6 + Math.floor(randomUnit(random) * 5))),
    )
    const codeLength = Math.max(0, targetLength - prefix.length)
    value = `${prefix}${randomCode(codeLength, random)}` || randomCode(1, random)
  }

  return value.slice(0, maxLength)
}

export function createRandomInput(field, random = Math.random) {
  const ui = getFieldUi(field)

  if (ui.input === 'select') {
    const options = getFieldSelectOptions(field)
    if (!options.length) return ''
    return options[randomIntBetween(0, options.length - 1, random)].value
  }

  if (ui.kind === 'int' || ui.kind === 'float') {
    return createRandomNumberInput(field, ui, random)
  }
  if (ui.kind === 'string') {
    return createRandomStringInput(field, ui, random)
  }
  if (ui.kind === 'bool') {
    return randomUnit(random) < 0.5
  }
  if (ui.kind === 'date') {
    if (ui.input === 'datetime-local' || ui.random?.mode === 'now-local') {
      return formatLocalDateTime(new Date())
    }
    return String(Date.now())
  }
  if (ui.kind === 'struct') return '{}'
  if (ui.kind === 'array') return '[]'
  return JSON.stringify(randomCode(8, random))
}

export function createInitialInput(field) {
  const ui = getFieldUi(field)
  if (!ui.hasDefault) return createRandomInput(field)

  if (ui.defaultValue === '@now-local') return formatLocalDateTime(new Date())
  if (ui.input === 'select') {
    const options = getFieldSelectOptions(field)
    const matched =
      options.find((option) => option.value === ui.defaultValue) ||
      options.find((option) => String(option.value) === String(ui.defaultValue)) ||
      options[0]
    return matched ? matched.value : ''
  }
  if (ui.kind === 'bool') return ui.defaultValue === true || ui.defaultValue === 'true'
  return ui.defaultValue === null || ui.defaultValue === undefined ? '' : String(ui.defaultValue)
}

function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '')
}

export function validateFieldInput(field, rawInput) {
  const ui = getFieldUi(field)
  const specs = field?.dataType?.specs || {}
  const label = getFieldLabel(field)
  const kind = ui.kind

  if (isBlank(rawInput)) {
    if (!ui.required) return { empty: true, value: undefined, error: '' }
    if (ui.input === 'datetime-local') return { empty: false, value: undefined, error: `请选择有效的${label}` }
    if (ui.input === 'select') return { empty: false, value: undefined, error: `请选择${label}` }
    return { empty: false, value: undefined, error: `请填写${label}` }
  }

  if (ui.input === 'select') {
    const options = getFieldSelectOptions(field)
    const matched =
      options.find((option) => option.value === rawInput) ||
      options.find((option) => String(option.value) === String(rawInput).trim())
    if (!matched) {
      if (!options.length) return { empty: false, value: undefined, error: `${label} 未定义可选值` }
      return {
        empty: false,
        value: undefined,
        error: `${label} 只能是 ${options.map((option) => option.value).join(' / ')}`,
      }
    }
    return { empty: false, value: matched.value, error: '' }
  }

  if (ui.input === 'datetime-local') {
    const date = new Date(rawInput)
    if (Number.isNaN(date.getTime())) {
      return { empty: false, value: undefined, error: `请选择有效的${label}` }
    }
    const value = ui.valueFormat === 'unix-ms' ? date.getTime() : Math.floor(date.getTime() / 1000)
    return { empty: false, value, error: '' }
  }

  if (kind === 'int' || kind === 'float') {
    const value = Number(String(rawInput).trim())
    if (!Number.isFinite(value)) return { empty: false, value: undefined, error: `${label} 必须是数字` }
    if (kind === 'int' && !Number.isInteger(value)) {
      return { empty: false, value: undefined, error: `${label} 必须是整数` }
    }
    const hasMin = specs.min !== null && specs.min !== undefined
    const hasMax = specs.max !== null && specs.max !== undefined
    if ((hasMin && value < specs.min) || (hasMax && value > specs.max)) {
      const range = formatRangeText(specs)
      return {
        empty: false,
        value: undefined,
        error: range ? `${label} 取值范围为 ${range}` : `${label} 超出取值范围`,
      }
    }
    return { empty: false, value, error: '' }
  }

  if (kind === 'string') {
    const text = String(rawInput).trim()
    if (!text) {
      return ui.required
        ? { empty: false, value: undefined, error: `请填写${label}` }
        : { empty: true, value: undefined, error: '' }
    }
    if (specs.length && text.length > specs.length) {
      return {
        empty: false,
        value: undefined,
        error: `${label} 长度不能超过 ${specs.length} 个字符`,
      }
    }
    return { empty: false, value: text, error: '' }
  }

  if (kind === 'bool') {
    if (rawInput === true || rawInput === false) return { empty: false, value: rawInput, error: '' }
    const text = String(rawInput).trim().toLowerCase()
    if (text === 'true') return { empty: false, value: true, error: '' }
    if (text === 'false') return { empty: false, value: false, error: '' }
    return { empty: false, value: undefined, error: `${label} 只能为 true 或 false` }
  }

  if (kind === 'enum') {
    const options = normalizeOptionList(specs.options)
    const matched =
      options.find((option) => option.value === rawInput) ||
      options.find((option) => String(option.value) === String(rawInput).trim())
    if (!matched) {
      return options.length
        ? {
            empty: false,
            value: undefined,
            error: `${label} 只能是 ${options.map((option) => option.value).join(' / ')}`,
          }
        : { empty: false, value: undefined, error: `${label} 未定义可选值` }
    }
    return { empty: false, value: matched.value, error: '' }
  }

  if (kind === 'date') {
    const text = String(rawInput).trim()
    const numeric = Number(text)
    const value = Number.isFinite(numeric) ? numeric : Date.parse(text)
    if (!Number.isFinite(value)) return { empty: false, value: undefined, error: `${label} 需为有效时间戳` }
    return { empty: false, value, error: '' }
  }

  if (kind === 'struct' || kind === 'array' || kind === 'json') {
    let parsed
    try {
      parsed = JSON.parse(String(rawInput))
    } catch {
      return { empty: false, value: undefined, error: `${label} 必须是合法 JSON` }
    }
    if (kind === 'struct' && !isPlainObject(parsed)) {
      return { empty: false, value: undefined, error: `${label} 必须是 JSON 对象` }
    }
    if (kind === 'array' && !Array.isArray(parsed)) {
      return { empty: false, value: undefined, error: `${label} 必须是 JSON 数组` }
    }
    return { empty: false, value: parsed, error: '' }
  }

  return { empty: false, value: rawInput, error: '' }
}
