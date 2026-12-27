const DEVICE_NAME_ALIASES = ['devicename', '设备名称', '设备名', 'device', '设备']

function cellText(value) {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString()
  }
  return String(value).replace(/\u00a0/g, ' ').replace(/^\uFEFF/, '').trim()
}

function normalizeHeader(value) {
  return cellText(value).replace(/[\s_-]+/g, '').toLowerCase()
}

export function findDeviceNameColumn(headerRow) {
  const headers = Array.isArray(headerRow) ? headerRow.map(cellText) : []
  const nonEmpty = headers
    .map((text, index) => ({ text, index }))
    .filter((item) => item.text)
  if (!nonEmpty.length) {
    throw new Error('Excel 第一行表头为空，请将第一行设置为表头')
  }

  for (const alias of DEVICE_NAME_ALIASES) {
    const found = headers.findIndex((header) => normalizeHeader(header) === alias)
    if (found >= 0) return found
  }

  const included = headers.findIndex((header) => {
    const normalized = normalizeHeader(header)
    return normalized.includes('devicename') || normalized.includes('设备名称')
  })
  if (included >= 0) return included

  if (nonEmpty.length === 1) return nonEmpty[0].index

  throw new Error('未找到设备名称列：请将第一行表头命名为 DeviceName 或 设备名称')
}

export function extractDevicesFromRows(rows) {
  if (!Array.isArray(rows) || !rows.length) {
    throw new Error('Excel 文件为空')
  }

  const headerRow = Array.isArray(rows[0]) ? rows[0] : []
  const columnIndex = findDeviceNameColumn(headerRow)
  const header = cellText(headerRow[columnIndex]) || '设备名称'
  const deviceNames = []
  const seen = new Set()
  const duplicates = []
  const missingRows = []
  let blankRows = 0

  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : []
    if (!row.some((cell) => cellText(cell))) {
      blankRows += 1
      continue
    }
    const name = cellText(row[columnIndex])
    if (!name) {
      missingRows.push(rowIndex + 1)
      continue
    }
    if (seen.has(name)) {
      duplicates.push(name)
      continue
    }
    seen.add(name)
    deviceNames.push(name)
  }

  if (!deviceNames.length) {
    const details = missingRows.length ? `，其中 ${missingRows.length} 行缺少设备名称` : ''
    throw new Error(`Excel 中没有可导入的设备数据${details}`)
  }

  return {
    deviceNames,
    header,
    columnIndex,
    totalRows: rows.length,
    blankRows,
    missingRows,
    duplicates,
  }
}
