import { createBatchEngine } from './batchEngine.js'
import { createDeviceStore } from './deviceStore.js'

export const BATCH_PREFIX = '/__batch'
export const DEVICE_PREFIX = '/__devices'

const JSON_BODY_LIMIT = 8 * 1024 * 1024
const IMPORT_BODY_LIMIT = 512 * 1024 * 1024

function matchesPrefix(url, prefix) {
  if (typeof url !== 'string') return false
  return url === prefix || url.startsWith(`${prefix}/`) || url.startsWith(`${prefix}?`)
}

function sendJson(res, statusCode, data) {
  if (res.headersSent || res.writableEnded) return
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

function parseUrl(req) {
  try {
    return new URL(req.url || '/', 'http://localhost')
  } catch {
    return new URL('http://localhost/')
  }
}

async function readText(req, limitBytes = JSON_BODY_LIMIT) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > limitBytes) throw new Error('请求内容过大')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

async function readJson(req) {
  const text = await readText(req)
  if (!text.trim()) return {}
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

/**
 * 逐行读取请求体，导入百万级名单时不会把整份文件读进内存。
 */
async function* iterateRequestLines(req, limitBytes = IMPORT_BODY_LIMIT) {
  let buffered = ''
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > limitBytes) throw new Error('导入文件过大')
    buffered += buffer.toString('utf8')
    let index = buffered.indexOf('\n')
    while (index >= 0) {
      const line = buffered.slice(0, index)
      buffered = buffered.slice(index + 1)
      yield line
      index = buffered.indexOf('\n')
    }
  }
  if (buffered.trim()) yield buffered
}

function listOf(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string' && value.trim()) return value.split(',').map((item) => item.trim()).filter(Boolean)
  return []
}

export function createPlatformBatchService({ root = process.cwd() } = {}) {
  const store = createDeviceStore({ root })
  const engine = createBatchEngine({ root, store })
  const ready = engine.init().catch(() => {})

  async function routeDevices(req, res, url) {
    const pathname = url.pathname.slice(DEVICE_PREFIX.length) || '/'

    if (pathname === '/index' && (req.method === 'GET' || req.method === 'HEAD')) {
      const products = await store.listProducts()
      sendJson(res, 200, { products, maxDevices: store.maxDevices })
      return
    }

    if (pathname === '/page' && req.method === 'GET') {
      const productRowId = url.searchParams.get('productRowId') || ''
      if (!productRowId) throw new Error('缺少 productRowId')
      const page = await store.readPage(productRowId, {
        offset: Number(url.searchParams.get('offset') || 0),
        limit: Number(url.searchParams.get('limit') || 40),
        query: url.searchParams.get('q') || '',
      })
      sendJson(res, 200, page)
      return
    }

    if (pathname === '/import' && req.method === 'POST') {
      const contentType = String(req.headers['content-type'] || '')
      const mode = url.searchParams.get('mode') === 'replace' ? 'replace' : 'append'
      const systemId = url.searchParams.get('systemId') || ''

      if (contentType.includes('application/json')) {
        const body = await readJson(req)
        const productRowId = String(body.productRowId || url.searchParams.get('productRowId') || '')
        if (!productRowId) throw new Error('缺少 productRowId')
        const names = listOf(body.names || body.devices)
        const result = await store.importDevices(productRowId, names, {
          mode: body.mode === 'replace' ? 'replace' : mode,
          systemId: body.systemId || systemId,
          defaultPropertySelected: body.defaultPropertySelected,
          defaultEventSelected: body.defaultEventSelected,
        })
        sendJson(res, 200, result)
        return
      }

      const productRowId = url.searchParams.get('productRowId') || ''
      if (!productRowId) throw new Error('缺少 productRowId')
      const result = await store.importDevices(productRowId, iterateRequestLines(req), {
        mode,
        systemId,
        defaultPropertySelected: url.searchParams.get('defaultPropertySelected') !== 'false',
        defaultEventSelected: url.searchParams.get('defaultEventSelected') !== 'false',
      })
      sendJson(res, 200, result)
      return
    }

    if (pathname === '/sync' && req.method === 'POST') {
      const body = await readJson(req)
      const productRowId = String(body.productRowId || '')
      if (!productRowId) throw new Error('缺少 productRowId')
      const result = await store.replaceDevices(productRowId, body.devices, {
        systemId: body.systemId || '',
      })
      sendJson(res, 200, result)
      return
    }

    if (pathname === '/flags' && req.method === 'POST') {
      const body = await readJson(req)
      const productRowId = String(body.productRowId || '')
      if (!productRowId) throw new Error('缺少 productRowId')
      if (Array.isArray(body.updates)) {
        sendJson(res, 200, await store.setDeviceFlags(productRowId, body.updates))
        return
      }
      sendJson(
        res,
        200,
        await store.setDefaults(productRowId, {
          propertySelected: body.propertySelected,
          eventSelected: body.eventSelected,
        }),
      )
      return
    }

    if (pathname === '/' && req.method === 'DELETE') {
      const productRowId = url.searchParams.get('productRowId') || ''
      if (!productRowId) throw new Error('缺少 productRowId')
      sendJson(res, 200, await store.removeRoster(productRowId))
      return
    }

    sendJson(res, 404, { error: '未知的设备名单接口' })
  }

  async function routeBatch(req, res, url) {
    const pathname = url.pathname.slice(BATCH_PREFIX.length) || '/'

    if (pathname === '/preview' && req.method === 'GET') {
      const result = await engine.preview({
        kind: url.searchParams.get('kind') || 'property',
        mode: url.searchParams.get('mode') || 'random',
        scope: {
          systemId: url.searchParams.get('systemId') || '',
          productRowIds: listOf(url.searchParams.get('productRowIds')),
        },
      })
      sendJson(res, 200, result)
      return
    }

    if (pathname === '/start' && req.method === 'POST') {
      const body = await readJson(req)
      sendJson(res, 200, await engine.start(body))
      return
    }

    if (pathname === '/status' && req.method === 'GET') {
      const id = url.searchParams.get('id') || ''
      const snapshot = await engine.status(id)
      if (!snapshot) {
        sendJson(res, 404, { error: '任务不存在' })
        return
      }
      sendJson(res, 200, snapshot)
      return
    }

    if (pathname === '/tasks' && req.method === 'GET') {
      sendJson(res, 200, { tasks: await engine.list() })
      return
    }

    if (pathname === '/report' && req.method === 'GET') {
      const id = url.searchParams.get('id') || ''
      const report = await engine.report(id)
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Content-Disposition', `attachment; filename="${id}.json"`)
      res.setHeader('Cache-Control', 'no-store')
      res.end(JSON.stringify(report, null, 2))
      return
    }

    if (req.method === 'POST' && ['/pause', '/resume', '/stop'].includes(pathname)) {
      const body = await readJson(req)
      const id = String(body.id || url.searchParams.get('id') || '')
      if (!id) throw new Error('缺少任务 ID')
      const action = pathname.slice(1)
      const snapshot = await engine[action](id)
      sendJson(res, 200, snapshot)
      return
    }

    sendJson(res, 404, { error: '未知的批量任务接口' })
  }

  async function handle(req, res, next) {
    const url = parseUrl(req)
    const isBatch = matchesPrefix(url.pathname, BATCH_PREFIX)
    const isDevice = matchesPrefix(url.pathname, DEVICE_PREFIX)
    if (!isBatch && !isDevice) {
      next()
      return
    }

    await ready
    try {
      if (isDevice) await routeDevices(req, res, url)
      else await routeBatch(req, res, url)
    } catch (error) {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 400, { error: error?.message || '请求处理失败' })
      }
    }
  }

  return { handle, store, engine }
}

export function platformBatchPlugin(options = {}) {
  return {
    name: 'platform-batch',
    configureServer(server) {
      const service = createPlatformBatchService({ ...options, root: options.root || server.config.root })
      server.middlewares.use(service.handle)
    },
    configurePreviewServer(server) {
      const service = createPlatformBatchService({ ...options, root: options.root || server.config.root })
      server.middlewares.use(service.handle)
    },
  }
}