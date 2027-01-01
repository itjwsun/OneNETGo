const BATCH_URL = '/__batch'
const DEVICE_URL = '/__devices'

async function requestJson(url, options = {}) {
  let response
  try {
    response = await fetch(url, { cache: 'no-store', ...options })
  } catch {
    throw new Error('未连接本地批量服务，请确认开发服务器正在运行')
  }
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      data = null
    }
  }
  if (!response.ok) {
    throw new Error(data?.error || `请求失败：HTTP ${response.status}`)
  }
  if (!data) throw new Error('服务端返回内容不是合法 JSON')
  return data
}

function postJson(url, body) {
  return requestJson(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  })
}

export function previewBatch({ kind, mode = 'random', systemId = '', productRowIds = [] }) {
  const params = new URLSearchParams({ kind, mode, systemId })
  if (productRowIds.length) params.set('productRowIds', productRowIds.join(','))
  return requestJson(`${BATCH_URL}/preview?${params.toString()}`)
}

export function startBatch(spec) {
  return postJson(`${BATCH_URL}/start`, spec)
}

export function fetchBatchStatus(id) {
  return requestJson(`${BATCH_URL}/status?id=${encodeURIComponent(id)}`)
}

export function fetchBatchTasks() {
  return requestJson(`${BATCH_URL}/tasks`)
}

export function pauseBatch(id) {
  return postJson(`${BATCH_URL}/pause`, { id })
}

export function resumeBatch(id) {
  return postJson(`${BATCH_URL}/resume`, { id })
}

export function stopBatch(id) {
  return postJson(`${BATCH_URL}/stop`, { id })
}

export function batchReportUrl(id) {
  return `${BATCH_URL}/report?id=${encodeURIComponent(id)}`
}

export function fetchDeviceIndex() {
  return requestJson(`${DEVICE_URL}/index`)
}

export function fetchDevicePage({ productRowId, offset = 0, limit = 20, query = '' }) {
  const params = new URLSearchParams({
    productRowId,
    offset: String(offset),
    limit: String(limit),
  })
  if (query) params.set('q', query)
  return requestJson(`${DEVICE_URL}/page?${params.toString()}`)
}

export function importDeviceText({ productRowId, text, mode = 'replace', systemId = '' }) {
  const params = new URLSearchParams({ productRowId, mode, systemId })
  return requestJson(`${DEVICE_URL}/import?${params.toString()}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain; charset=utf-8' },
    body: text,
  })
}

export function syncProductDevices({ productRowId, devices, systemId = '' }) {
  return postJson(`${DEVICE_URL}/sync`, { productRowId, devices, systemId })
}

export function setRosterDefaults({ productRowId, propertySelected, eventSelected }) {
  return postJson(`${DEVICE_URL}/flags`, { productRowId, propertySelected, eventSelected })
}

export function updateDeviceFlags({ productRowId, updates }) {
  return postJson(`${DEVICE_URL}/flags`, { productRowId, updates })
}

export async function deleteRoster(productRowId) {
  return requestJson(`${DEVICE_URL}?productRowId=${encodeURIComponent(productRowId)}`, {
    method: 'DELETE',
  })
}