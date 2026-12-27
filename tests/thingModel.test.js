import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_CONFIG } from '../src/config.js'
import {
  BUILTIN_THING_MODEL,
  createInitialInput,
  createRandomInput,
  getEffectiveThingModel,
  getFieldDisplay,
  getFieldDomId,
  getFieldLabel,
  getFieldSelectOptions,
  getFieldUi,
  getModelSignature,
  getModelStats,
  normalizeThingModel,
  normalizeUploadedThingModel,
  parseThingModelJson,
  validateFieldInput,
} from '../src/thingModel.js'

function sampleModel() {
  return {
    properties: [
      {
        identifier: 'appId',
        name: '应用code',
        functionType: 'u',
        accessMode: 'rw',
        functionMode: 'property',
        desc: null,
        dataType: { type: 'string', specs: { length: '256' } },
      },
      {
        identifier: 'noise',
        name: '噪声值',
        functionType: 'u',
        accessMode: 'rw',
        functionMode: 'property',
        desc: null,
        dataType: { type: 'float', specs: { min: '-999', max: '99999', unit: null, step: null } },
      },
      {
        identifier: 'pm10',
        name: 'pm10',
        functionType: 'u',
        accessMode: 'rw',
        functionMode: 'property',
        desc: null,
        dataType: { type: 'float', specs: { min: '-999', max: '99999', unit: null, step: null } },
      },
      {
        identifier: 'pm2p5',
        name: 'PM25',
        functionType: 'u',
        accessMode: 'rw',
        functionMode: 'property',
        desc: null,
        dataType: { type: 'float', specs: { min: '-9999', max: '999999', unit: null, step: null } },
      },
    ],
    events: [
      {
        identifier: 'content',
        name: '告警',
        desc: '',
        functionMode: 'event',
        functionType: 'u',
        eventType: 'alert',
        outputData: [
          {
            identifier: 'alarmId',
            name: '标识该告警类型',
            dataType: { type: 'int32', specs: { min: '-9999', max: '999999999', unit: null, step: null } },
          },
          {
            identifier: 'alarmName',
            name: '告警名称',
            dataType: { type: 'string', specs: { length: '256' } },
          },
          {
            identifier: 'alarmText',
            name: '告警内容',
            dataType: { type: 'string', specs: { length: '256' } },
          },
          {
            identifier: 'level',
            name: '告警等级',
            dataType: { type: 'int32', specs: { min: '-9999', max: '999999999', unit: null, step: null } },
          },
        ],
      },
    ],
    services: [],
  }
}

function seededRandom(seed = 1) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
}

function sampleFields(model) {
  return [...model.properties, ...model.events[0].outputData]
}

describe('物模型解析与规范化', () => {
  it('解析产品物模型样本，保留属性字段、范围与事件输出要求', () => {
    const model = parseThingModelJson(JSON.stringify(sampleModel()), 'model-I41kFEdGjr.json')

    assert.equal(model.fileName, 'model-I41kFEdGjr.json')
    assert.equal(model.source, 'uploaded')
    assert.deepEqual(
      model.properties.map((field) => field.identifier),
      ['appId', 'noise', 'pm10', 'pm2p5'],
    )
    assert.equal(model.properties[0].name, '应用code')
    assert.equal(model.properties[0].dataType.type, 'string')
    assert.equal(model.properties[0].dataType.specs.length, 256)
    assert.equal(model.properties[1].dataType.specs.min, -999)
    assert.equal(model.properties[1].dataType.specs.max, 99999)
    assert.equal(model.properties[1].dataType.specs.step, null)
    assert.equal(model.properties[3].dataType.specs.min, -9999)
    assert.equal(model.properties[3].dataType.specs.max, 999999)

    assert.equal(model.events.length, 1)
    assert.equal(model.events[0].identifier, 'content')
    assert.equal(model.events[0].name, '告警')
    assert.equal(model.events[0].eventType, 'alert')
    assert.deepEqual(
      model.events[0].outputData.map((field) => field.identifier),
      ['alarmId', 'alarmName', 'alarmText', 'level'],
    )
    assert.deepEqual(getModelStats(model), { propertyCount: 4, eventCount: 1, outputCount: 4 })
  })

  it('允许 UTF-8 BOM，并拒绝非法 JSON 与非法物模型结构', () => {
    const model = parseThingModelJson(`\uFEFF${JSON.stringify(sampleModel())}`, 'bom.json')
    assert.equal(model.properties.length, 4)

    assert.throws(() => parseThingModelJson('{bad json', 'bad.json'), /不是合法的 JSON/)
    assert.throws(() => parseThingModelJson('[]', 'arr.json'), /必须是 JSON 对象/)
    assert.throws(() => normalizeThingModel({ properties: {} }), /properties 必须是数组/)
    assert.throws(() => normalizeThingModel({ events: 'nope' }), /events 必须是数组/)
    assert.throws(() => normalizeThingModel({ properties: [{ name: '无标识' }] }), /缺少 identifier/)
    assert.throws(() => normalizeThingModel({ properties: [{ identifier: 'a' }] }), /缺少 dataType/)
    assert.throws(
      () => normalizeThingModel({ properties: [{ identifier: 'a', dataType: {} }] }),
      /dataType.type/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          properties: [{ identifier: 'a', dataType: { type: 'int32', specs: { min: '10', max: '1' } } }],
        }),
      /min 不能大于 specs\.max/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          properties: [{ identifier: 'a', dataType: { type: 'float', specs: { step: '0' } } }],
        }),
      /step 必须大于 0/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          properties: [{ identifier: 'a', dataType: { type: 'float', specs: { min: 'abc' } } }],
        }),
      /必须是有效数字/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          properties: [{ identifier: 'a', dataType: { type: 'string', specs: { length: '0' } } }],
        }),
      /length 必须为正整数/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          properties: [
            { identifier: 'dup', dataType: { type: 'string' } },
            { identifier: 'dup', dataType: { type: 'int32' } },
          ],
        }),
      /属性标识符重复/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          events: [
            { identifier: 'e', outputData: [] },
            { identifier: 'e', outputData: [] },
          ],
        }),
      /事件标识符重复/,
    )
    assert.throws(
      () => normalizeThingModel({ events: [{ identifier: 'e', outputData: {} }] }),
      /outputData 必须是数组/,
    )
    assert.throws(
      () =>
        normalizeThingModel({
          events: [
            {
              identifier: 'e',
              outputData: [
                { identifier: 'x', dataType: { type: 'string' } },
                { identifier: 'x', dataType: { type: 'string' } },
              ],
            },
          ],
        }),
      /输出字段重复/,
    )
    assert.throws(() => normalizeThingModel({ properties: [], events: [], services: [] }), /未定义任何属性或事件/)
  })

  it('支持枚举、布尔、日期、结构体与数组等数据类型', () => {
    const model = normalizeThingModel({
      properties: [
        { identifier: 'mode', dataType: { type: 'enum', specs: { 0: '关闭', 1: '开启' } } },
        { identifier: 'flag', dataType: { type: 'bool', specs: {} } },
        { identifier: 'at', dataType: { type: 'date', specs: {} } },
        { identifier: 'cfg', dataType: { type: 'struct', specs: {} } },
        { identifier: 'list', dataType: { type: 'array', specs: {} } },
      ],
    })

    assert.deepEqual(model.properties[0].dataType.specs.options, [
      { value: 0, label: '关闭' },
      { value: 1, label: '开启' },
    ])
    assert.deepEqual(
      model.properties.map((field) => getFieldUi(field).input),
      ['select', 'select', 'text', 'json', 'json'],
    )

    const random = seededRandom(7)
    for (const field of model.properties) {
      const input = createRandomInput(field, random)
      const checked = validateFieldInput(field, input)
      assert.equal(checked.error, '', `${field.identifier} 随机值应合法`)
      assert.equal(checked.empty, false)
    }
    assert.ok([0, 1].includes(validateFieldInput(model.properties[0], createRandomInput(model.properties[0], random)).value))
    assert.equal(typeof validateFieldInput(model.properties[1], true).value, 'boolean')
    assert.equal(typeof validateFieldInput(model.properties[2], String(Date.now())).value, 'number')
    assert.deepEqual(validateFieldInput(model.properties[3], '{}').value, {})
    assert.deepEqual(validateFieldInput(model.properties[4], '[]').value, [])
    assert.equal(validateFieldInput(model.properties[3], '[]').error, 'cfg 必须是 JSON 对象')
    assert.equal(validateFieldInput(model.properties[4], '{}').error, 'list 必须是 JSON 数组')
    assert.equal(validateFieldInput(model.properties[0], '9').error, 'mode 只能是 0 / 1')
  })

  it('持久化规范化丢弃损坏物模型，合法物模型保持可用', () => {
    const parsed = parseThingModelJson(JSON.stringify(sampleModel()), 'sample.json')
    const stored = normalizeUploadedThingModel(JSON.parse(JSON.stringify(parsed)))
    assert.deepEqual(stored, parsed)
    assert.equal(normalizeUploadedThingModel(null), null)
    assert.equal(normalizeUploadedThingModel({ properties: [{ identifier: '' }] }), null)
  })
})

describe('内置示例物模型与字段校验', () => {
  it('未上传物模型时沿用文档示例属性与事件默认值', () => {
    const model = getEffectiveThingModel(null)
    assert.equal(model, BUILTIN_THING_MODEL)
    assert.deepEqual(
      model.properties.map((field) => field.identifier),
      ['STCD', 'PH', 'CODMN', 'TM'],
    )
    assert.deepEqual(
      model.events[0].outputData.map((field) => field.identifier),
      ['alarmId', 'level', 'alarmName', 'alarmText'],
    )

    const [stcd, ph, codmn, tm] = model.properties
    assert.equal(createInitialInput(stcd), DEFAULT_CONFIG.deviceName)
    assert.equal(validateFieldInput(stcd, createInitialInput(stcd)).value, DEFAULT_CONFIG.deviceName)
    assert.equal(validateFieldInput(ph, createInitialInput(ph)).value, 7)
    assert.equal(validateFieldInput(codmn, createInitialInput(codmn)).value, 9.56)
    const tmChecked = validateFieldInput(tm, createInitialInput(tm))
    assert.ok(Number.isInteger(tmChecked.value))
    assert.equal(validateFieldInput(tm, '2024-05-13T18:02:15').value, Math.floor(new Date('2024-05-13T18:02:15').getTime() / 1000))
    assert.equal(validateFieldInput(tm, '2024-05-13T18:02:15').error, '')

    const [alarmId, level, alarmName, alarmText] = model.events[0].outputData
    assert.equal(validateFieldInput(alarmId, createInitialInput(alarmId)).value, 123)
    assert.equal(validateFieldInput(level, createInitialInput(level)).value, 1)
    assert.equal(validateFieldInput(alarmName, createInitialInput(alarmName)).value, '水位过高')
    assert.equal(validateFieldInput(alarmText, createInitialInput(alarmText)).value, '超限10')
  })

  it('保留文档示例校验文案与可选字段行为', () => {
    const [stcd, ph, codmn, tm] = BUILTIN_THING_MODEL.properties
    assert.equal(validateFieldInput(stcd, '').error, '请填写测站编码 STCD')
    assert.equal(validateFieldInput(stcd, 'x'.repeat(257)).error, '测站编码 STCD 长度不能超过 256 个字符')
    assert.equal(validateFieldInput(ph, '').empty, true)
    assert.equal(validateFieldInput(ph, '').error, '')
    assert.equal(validateFieldInput(ph, 'abc').error, 'pH 值 PH 必须是数字')
    assert.equal(validateFieldInput(ph, '10000').error, 'pH 值 PH 取值范围为 0 ~ 9999')
    assert.equal(validateFieldInput(codmn, '-1').error, '高锰酸盐指数 CODMN 取值范围为 0 ~ 999999')
    assert.equal(validateFieldInput(tm, '').error, '请选择有效的采样时间 TM')

    const [alarmId, level, alarmName, alarmText] = BUILTIN_THING_MODEL.events[0].outputData
    assert.equal(validateFieldInput(alarmId, '').error, '请填写事件标识 alarmId')
    assert.equal(validateFieldInput(alarmId, '1.5').error, '事件标识 alarmId 必须是整数')
    assert.equal(validateFieldInput(level, '5').error, '告警级别 level 只能是 1 / 2 / 3 / 4')
    assert.equal(validateFieldInput(alarmName, '').error, '请填写告警名称 alarmName')
    assert.equal(validateFieldInput(alarmText, '   ').error, '请填写告警内容 alarmText')
  })

  it('上传模型展示元数据由类型与约束自动派生', () => {
    const model = parseThingModelJson(JSON.stringify(sampleModel()), 'sample.json')
    const [appId, noise, pm10] = model.properties

    assert.deepEqual(getFieldDisplay(appId), { name: '应用code', identifier: 'appId' })
    assert.deepEqual(getFieldDisplay(pm10), { name: '', identifier: 'pm10' })
    assert.equal(getFieldLabel(noise), '噪声值 noise')
    assert.equal(getFieldLabel(pm10), 'pm10')
    assert.equal(getFieldDomId(noise, 'prop', 1), 'prop-noise')
    assert.equal(getFieldUi(appId).input, 'text')
    assert.equal(getFieldUi(appId).required, true)
    assert.match(getFieldUi(appId).hint, /最长 256 个字符/)
    assert.equal(getFieldUi(noise).input, 'number')
    assert.equal(getFieldUi(noise).step, 'any')
    assert.match(getFieldUi(noise).hint, /-999 ~ 99999/)
    assert.equal(getFieldUi(model.events[0].outputData[0]).input, 'number')
    assert.equal(getFieldUi(model.events[0].outputData[0]).step, 1)

    const boolField = normalizeThingModel({
      properties: [{ identifier: 'flag', dataType: { type: 'bool' } }],
    }).properties[0]
    assert.deepEqual(getFieldSelectOptions(boolField), [
      { value: true, label: 'true' },
      { value: false, label: 'false' },
    ])
  })
})

describe('按物模型约束随机生成上报数据', () => {
  it('随机属性满足样本物模型的数量、类型、长度与范围要求', () => {
    const model = parseThingModelJson(JSON.stringify(sampleModel()), 'sample.json')
    const random = seededRandom(2024)
    const seenStrings = new Set()
    const seenNumbers = new Set()

    for (let round = 0; round < 300; round += 1) {
      for (const field of model.properties) {
        const input = createRandomInput(field, random)
        const checked = validateFieldInput(field, input)
        assert.equal(checked.error, '', `${field.identifier} 第 ${round} 次随机值不合法：${input}`)
        assert.equal(checked.empty, false)

        if (field.identifier === 'appId') {
          assert.equal(typeof checked.value, 'string')
          assert.ok(checked.value.length >= 1 && checked.value.length <= 256)
          seenStrings.add(checked.value)
        } else {
          assert.equal(typeof checked.value, 'number')
          assert.ok(Number.isFinite(checked.value))
          assert.ok(checked.value >= field.dataType.specs.min)
          assert.ok(checked.value <= field.dataType.specs.max)
          if (field.identifier === 'noise') seenNumbers.add(checked.value)
        }
      }
    }

    assert.ok(seenStrings.size > 50, '字符串应随机变化')
    assert.ok(seenNumbers.size > 50, '数值应随机变化')
  })

  it('随机事件输出满足样本事件字段要求', () => {
    const model = parseThingModelJson(JSON.stringify(sampleModel()), 'sample.json')
    const random = seededRandom(99)
    const outputs = model.events[0].outputData

    for (let round = 0; round < 200; round += 1) {
      for (const field of outputs) {
        const checked = validateFieldInput(field, createRandomInput(field, random))
        assert.equal(checked.error, '', `${field.identifier} 随机值不合法`)
        if (field.identifier === 'alarmId' || field.identifier === 'level') {
          assert.ok(Number.isInteger(checked.value))
          assert.ok(checked.value >= -9999 && checked.value <= 999999999)
        } else {
          assert.equal(typeof checked.value, 'string')
          assert.ok(checked.value.length >= 1 && checked.value.length <= 256)
        }
      }
    }
  })

  it('随机值遵循步长、整数与合理精度约束', () => {
    const model = normalizeThingModel({
      properties: [
        {
          identifier: 'steppedFloat',
          dataType: { type: 'float', specs: { min: '1', max: '3', step: '0.5' } },
        },
        {
          identifier: 'steppedInt',
          dataType: { type: 'int32', specs: { min: '10', max: '30', step: '5' } },
        },
        {
          identifier: 'plainInt',
          dataType: { type: 'int32', specs: { min: '-5', max: '5' } },
        },
        {
          identifier: 'shortText',
          dataType: { type: 'string', specs: { length: '3' } },
        },
      ],
    })
    const random = seededRandom(5)

    for (let round = 0; round < 150; round += 1) {
      const steppedFloat = validateFieldInput(model.properties[0], createRandomInput(model.properties[0], random))
      assert.equal(steppedFloat.error, '')
      assert.ok([1, 1.5, 2, 2.5, 3].includes(steppedFloat.value), `非步长值：${steppedFloat.value}`)

      const steppedInt = validateFieldInput(model.properties[1], createRandomInput(model.properties[1], random))
      assert.equal(steppedInt.error, '')
      assert.ok([10, 15, 20, 25, 30].includes(steppedInt.value), `非步长整数：${steppedInt.value}`)

      const plainInt = validateFieldInput(model.properties[2], createRandomInput(model.properties[2], random))
      assert.equal(plainInt.error, '')
      assert.ok(Number.isInteger(plainInt.value) && plainInt.value >= -5 && plainInt.value <= 5)

      const shortText = validateFieldInput(model.properties[3], createRandomInput(model.properties[3], random))
      assert.equal(shortText.error, '')
      assert.ok(shortText.value.length >= 1 && shortText.value.length <= 3)
    }
  })

  it('内置示例物模型随机数据同样满足字段规范', () => {
    const random = seededRandom(314)
    const fields = sampleFields({ properties: BUILTIN_THING_MODEL.properties, events: BUILTIN_THING_MODEL.events })

    for (let round = 0; round < 120; round += 1) {
      for (const field of fields) {
        const checked = validateFieldInput(field, createRandomInput(field, random))
        assert.equal(checked.error, '', `${field.identifier} 随机值不合法`)
        if (field.identifier === 'STCD') assert.match(checked.value, /^ST\d+[A-Za-z0-9]+$/)
        if (field.identifier === 'PH') assert.ok(checked.value >= 0 && checked.value <= 14)
        if (field.identifier === 'CODMN') assert.ok(checked.value >= 0 && checked.value <= 20)
        if (field.identifier === 'alarmId') assert.ok(Number.isInteger(checked.value) && checked.value >= 1 && checked.value <= 9999)
        if (field.identifier === 'level') assert.ok([1, 2, 3, 4].includes(checked.value))
        if (field.identifier === 'alarmName') assert.match(checked.value, /^告警-/)
        if (field.identifier === 'alarmText') assert.match(checked.value, /^随机告警内容 /)
        if (field.identifier === 'TM') assert.ok(checked.value <= Math.floor(Date.now() / 1000) + 1)
      }
    }
  })
})

describe('物模型兼容性签名', () => {
  it('同一物模型不同文件名视为兼容，字段或范围变化视为不一致', () => {
    const first = parseThingModelJson(JSON.stringify(sampleModel()), 'a.json')
    const second = parseThingModelJson(JSON.stringify(sampleModel()), 'b.json')
    assert.equal(getModelSignature(first), getModelSignature(second))

    const changed = sampleModel()
    changed.properties[1].dataType.specs.max = '9999'
    const changedModel = parseThingModelJson(JSON.stringify(changed), 'changed.json')
    assert.notEqual(getModelSignature(first), getModelSignature(changedModel))
    assert.notEqual(getModelSignature(first), getModelSignature(BUILTIN_THING_MODEL))
  })
})
