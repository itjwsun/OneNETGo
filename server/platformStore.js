import fs from 'node:fs/promises'
import path from 'node:path'

export const STORE_PREFIX = '/__storage/platforms'
export const STORE_FILE = 'data/platforms.json'
const MAX_BODY_BYTES = 64 * 1024 * 1024

function matchesStorePath(url) {
  if (typeof url !== 'string') return false
  return url === STORE_PREFIX || url.startsWith(`${STORE_PREFIX}?`)
}

function sendJson(res, statusCode, data) {
  if (res.headersSent || res.writableEnded) return
  res.statusCode = statusCode
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(data))
}

async function readBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new Error('配置内容过大，无法保存')
    chunks.push(buffer)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export function createPlatformStoreMiddleware({ root = process.cwd(), file = STORE_FILE } = {}) {
  const filePath = path.resolve(root, file)
  let queue = Promise.resolve()

  return async function platformStore(req, res, next) {
    if (!matchesStorePath(req.url)) return next()

    if (req.method === 'GET' || req.method === 'HEAD') {
      try {
        const text = await fs.readFile(filePath, 'utf8')
        res.statusCode = 200
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.setHeader('Cache-Control', 'no-store')
        res.end(req.method === 'HEAD' ? undefined : text)
      } catch (error) {
        if (error?.code === 'ENOENT') {
          sendJson(res, 404, { error: '尚未保存过配置' })
          return
        }
        sendJson(res, 500, { error: `读取配置文件失败：${error?.message || '未知错误'}` })
      }
      return
    }

    if (req.method !== 'PUT' && req.method !== 'POST') {
      sendJson(res, 405, { error: '仅支持 GET / PUT' })
      return
    }

    try {
      const body = await readBody(req)
      JSON.parse(body)
      queue = queue.then(async () => {
        await fs.mkdir(path.dirname(filePath), { recursive: true })
        const tempPath = `${filePath}.tmp`
        await fs.writeFile(tempPath, body, 'utf8')
        await fs.rename(tempPath, filePath)
      })
      await queue
      sendJson(res, 200, { saved: true, file })
    } catch (error) {
      sendJson(res, 400, { error: error?.message || '配置文件保存失败' })
    }
  }
}

export function platformStorePlugin(options = {}) {
  return {
    name: 'platform-store',
    configureServer(server) {
      server.middlewares.use(
        createPlatformStoreMiddleware({ ...options, root: options.root || server.config.root }),
      )
    },
    configurePreviewServer(server) {
      server.middlewares.use(
        createPlatformStoreMiddleware({ ...options, root: options.root || server.config.root }),
      )
    },
  }
}