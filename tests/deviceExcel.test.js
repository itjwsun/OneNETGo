import test from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { readSheet } from 'read-excel-file/node'
import { extractDevicesFromRows, findDeviceNameColumn } from '../src/deviceExcel.js'

const fixturePath = fileURLToPath(new URL('./fixtures/devices.xlsx', import.meta.url))

test('识别设备名称表头列', () => {
  assert.equal(findDeviceNameColumn(['序号', 'DeviceName', '备注']), 1)
  assert.equal(findDeviceNameColumn(['序号', '设备名称', '备注']), 1)
  assert.equal(findDeviceNameColumn(['设备名', '说明']), 0)
  assert.equal(findDeviceNameColumn(['设备名称（DeviceName）', '备注']), 0)
  assert.equal(findDeviceNameColumn(['自定义列名']), 0)
  assert.equal(findDeviceNameColumn([null, 'device_name', '备注']), 1)
})

test('无法识别表头或表头为空时给出明确错误', () => {
  assert.throws(() => findDeviceNameColumn([]), /第一行表头为空/)
  assert.throws(() => findDeviceNameColumn([null, '   ', '']), /第一行表头为空/)
  assert.throws(() => findDeviceNameColumn(['序号', '备注']), /未找到设备名称列/)
})

test('从表头之后的行解析设备名称并跳过空行、缺名称行与重复项', () => {
  const rows = [
    ['序号', '设备名称', '备注'],
    [1, ' dev-001 ', '一号设备'],
    [2, 13800138000, '数字设备名'],
    [null, null, null],
    [3, 'dev-001', '重复设备'],
    [4, '', '缺少名称'],
    [5, 'dev-003', ''],
  ]
  const parsed = extractDevicesFromRows(rows)
  assert.deepEqual(parsed.deviceNames, ['dev-001', '13800138000', 'dev-003'])
  assert.equal(parsed.header, '设备名称')
  assert.equal(parsed.columnIndex, 1)
  assert.equal(parsed.totalRows, 7)
  assert.equal(parsed.blankRows, 1)
  assert.deepEqual(parsed.missingRows, [6])
  assert.deepEqual(parsed.duplicates, ['dev-001'])
})

test('仅有一列时使用第一列，表头名称可任意', () => {
  const parsed = extractDevicesFromRows([
    ['设备清单'],
    ['dev-a'],
    ['dev-b'],
  ])
  assert.deepEqual(parsed.deviceNames, ['dev-a', 'dev-b'])
  assert.equal(parsed.columnIndex, 0)
})

test('空表、仅表头或全部缺少名称时报错', () => {
  assert.throws(() => extractDevicesFromRows([]), /Excel 文件为空/)
  assert.throws(() => extractDevicesFromRows([['DeviceName']]), /没有可导入的设备数据/)
  assert.throws(
    () => extractDevicesFromRows([['DeviceName', '备注'], [null, '无名称']]),
    /1 行缺少设备名称/,
  )
})

test('解析真实 .xlsx 文件的第一张工作表', async () => {
  const rows = await readSheet(fixturePath)
  const parsed = extractDevicesFromRows(rows)
  assert.equal(parsed.header, '设备名称')
  assert.deepEqual(parsed.deviceNames, ['dev-import-001', 'dev-import-002', '13800138000'])
  assert.deepEqual(parsed.duplicates, ['dev-import-001'])
  assert.equal(parsed.missingRows.length, 1)
})
