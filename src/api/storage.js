const STORE_URL = '/__storage/platforms'

export async function fetchStoredState() {
  let response
  try {
    response = await fetch(STORE_URL, { headers: { accept: 'application/json' }, cache: 'no-store' })
  } catch {
    throw new Error('未连接本机文件存储服务')
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`读取配置文件失败：HTTP ${response.status}`)
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) {
    throw new Error('未连接本机文件存储服务')
  }
  const text = await response.text()
  if (!text.trim()) return null
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('配置文件内容不是合法 JSON')
  }
}

export async function saveStoredState(state) {
  let response
  try {
    response = await fetch(STORE_URL, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(state),
    })
  } catch {
    throw new Error('未连接本机文件存储服务')
  }
  if (!response.ok) {
    let message = `写入配置文件失败：HTTP ${response.status}`
    try {
      const data = await response.json()
      if (data?.error) message = String(data.error)
    } catch {
      /* 忽略响应解析失败 */
    }
    throw new Error(message)
  }
  return response.json().catch(() => null)
}