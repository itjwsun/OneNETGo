import assert from 'node:assert/strict'
import http from 'node:http'
import { test } from 'node:test'
import { createHttpClient } from '../server/httpClient.js'

function startServer(handler) {
  const server = http.createServer(handler)
  let connections = 0
  server.on('connection', () => {
    connections += 1
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, connections: () => connections })
    })
  })
}

function closeServer(server) {
  server.closeAllConnections?.()
  return new Promise((resolve) => server.close(() => resolve()))
}

test('httpClient：keep-alive 复用连接，响应结构与 fetch 子集兼容', async () => {
  const { server, port, connections } = await startServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      res.statusCode = 200
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify({ errno: 0, echo: body }))
    })
  })
  const client = createHttpClient({ maxSockets: 4 })
  try {
    const base = `http://127.0.0.1:${port}`

    const r1 = await client.request(`${base}/ping`, {
      method: 'POST',
      body: '{"a":1}',
      headers: { 'Content-Type': 'application/json' },
    })
    assert.equal(r1.status, 200)
    assert.equal(r1.ok, true)
    const text1 = await r1.text()
    assert.match(text1, /"errno":0/)
    assert.match(text1, /"echo":/)

    // 第二次请求应复用同一个 TCP 连接
    const r2 = await client.request(`${base}/ping`, { method: 'POST', body: '{"a":2}' })
    assert.equal(r2.status, 200)
    await r2.text()
    await new Promise((resolve) => setTimeout(resolve, 30))

    assert.equal(connections(), 1, `keep-alive 应复用连接，实际新建了 ${connections()} 条`)
    assert.equal(client.agentCount(), 1, '同一 origin 只应创建一个 Agent')
  } finally {
    client.close()
    await closeServer(server)
  }
})

test('httpClient：请求超时会被拒绝', async () => {
  const { server, port } = await startServer(() => {
    /* 故意不响应，触发超时 */
  })
  const client = createHttpClient()
  try {
    await assert.rejects(
      client.request(`http://127.0.0.1:${port}/slow`, { method: 'GET', timeoutMs: 120 }),
      /超时|ETIMEDOUT/,
    )
  } finally {
    client.close()
    await closeServer(server)
  }
})

test('httpClient：AbortSignal 取消会抛出 AbortError', async () => {
  const { server, port } = await startServer(() => {
    /* 不响应 */
  })
  const client = createHttpClient()
  try {
    const controller = new AbortController()
    const promise = client.request(`http://127.0.0.1:${port}/slow`, {
      method: 'GET',
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 30)
    await assert.rejects(promise, (error) => error?.name === 'AbortError')
  } finally {
    client.close()
    await closeServer(server)
  }
})
