import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { buildTopic, createMessageId, getErrorHint, getErrorLabel, getReportPath, validateBaseUrl } from '../src/api/onenet.js'
import { THING_MODEL_VERSION } from '../src/config.js'
import {
  createRandomInput,
  formatLocalDateTime,
  getFieldUi,
  validateFieldInput,
} from '../src/thingModel.js'
import { createDeviceToken } from './token.js'
import { createHttpClient } from './httpClient.js'

/**
 * 服务端批量上报引擎：
 * - 设备名单从 NDJSON 流式读取（或退回 platforms.json 内的小名单），不整体常驻内存
 * - 每台设备独立生成 Token 与新随机值，保证每次上报数据都不同
 * - 受限并发 + 速率令牌 + 指数退避重试 + 平台限流自适应降速
 * - 断点续传（进度落盘 data/batch/<任务>.json），暂停/继续/停止可随时操作
 */

const TASK_DIR = 'data/batch'
const CONFIG_FILE = 'data/platforms.json'
const MAX_CONCURRENCY = 64
const MAX_RATE_PER_SECOND = 2000
const MAX_FAILURE_SAMPLES = 200
const MAX_SUCCESS_SAMPLES = 20
const CHECKPOINT_EVERY = 200
const CHECKPOINT_INTERVAL_MS = 3000
const FAILURE_LOG_LIMIT = 5000
const TASK_FILE_KEEP = 50
const RATE_RECOVER_INTERVAL_MS = 1000
const RATE_THROTTLE_COOLDOWN_MS = 3000
const ACTIVE_STATUSES = new Set(['running', 'paused'])
const TOKEN_CACHE_LIMIT = 50000
const TOKEN_EXPIRY_MARGIN_SECONDS = 60
const FAILURE_LOG_FLUSH_EVERY = 500
const MAX_REPEAT_INTERVAL_SECONDS = 86400
const SHUTDOWN_GRACE_MS = 1500
const SHUTDOWN_SIGNALS = ['SIGINT', 'SIGTERM']

let shutdownRegistered = false
const shutdownHandlers = new Set()

/**
 * 进程退出（Ctrl+C / 容器 SIGTERM）时优雅收尾：把运行中的任务落盘为 interrupted，
 * 避免断点丢失。监听器只注册一次，所有引擎实例共享。
 */
function registerShutdown(handler) {
  shutdownHandlers.add(handler)
  if (shutdownRegistered) return
  shutdownRegistered = true
  for (const signalName of SHUTDOWN_SIGNALS) {
    process.once(signalName, () => {
      const all = [...shutdownHandlers].map((handler) => {
        try {
          return handler()
        } catch {
          return null
        }
      })
      Promise.race([
        Promise.allSettled(all),
        new Promise((resolve) => setTimeout(resolve, SHUTDOWN_GRACE_MS)),
      ]).finally(() => process.exit(0))
    })
  }
}

function nowIso() {
  return new Date().toISOString()
}

function createTaskId() {
  return `batch-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (!ms || ms <= 0) {
      resolve()
      return
    }
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(finish, ms)
    function finish() {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', finish)
      resolve()
    }
    signal?.addEventListener?.('abort', finish, { once: true })
  })
}

function clampInt(value, min, max, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

let lastMessageId = 0

/**
 * 消息 ID 必须全局唯一（同毫秒内并发的多台设备不能重复），
 * 这里在时间戳基础上做单调递增。
 */
function nextMessageId() {
  const now = Number(createMessageId())
  lastMessageId = Number.isFinite(now) && now > lastMessageId ? now : lastMessageId + 1
  return String(lastMessageId)
}

function normalizeSpec(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const kind = source.kind === 'event' ? 'event' : 'property'
  const scopeSource = source.scope && typeof source.scope === 'object' ? source.scope : {}
  const productRowIds = Array.isArray(scopeSource.productRowIds)
    ? scopeSource.productRowIds.map((id) => String(id ?? '').trim()).filter(Boolean)
    : []
  const mode = source.mode === 'fixed' ? 'fixed' : 'random'
  const payload = mode === 'fixed' && source.payload && typeof source.payload === 'object'
    ? source.payload
    : null

  return {
    kind,
    scope: {
      systemId: String(scopeSource.systemId ?? '').trim(),
      productRowIds,
    },
    mode,
    payload,
    eventIdentifier: String(source.eventIdentifier ?? '').trim(),
    concurrency: clampInt(source.concurrency, 1, MAX_CONCURRENCY, 8),
    ratePerSecond: clampInt(source.ratePerSecond, 0, MAX_RATE_PER_SECOND, 0),
    retryMax: clampInt(source.retryMax, 0, 5, 2),
    timeoutMs: clampInt(source.timeoutMs, 3000, 60000, 15000),
    repeatIntervalSeconds: clampInt(source.repeatIntervalSeconds, 0, MAX_REPEAT_INTERVAL_SECONDS, 0),
  }
}

function shouldRetryFailure(result) {
  if (!result?.failure) return false
  if (result.failure.code === 'NETWORK_ERROR' || result.failure.code === 'TIMEOUT') return true
  const status = Number(result.httpStatus)
  return status === 429 || status >= 500
}

function isThrottleFailure(result) {
  const status = Number(result.httpStatus)
  if (status === 429 || status >= 500) return true
  return result?.failure?.code === 'NETWORK_ERROR'
}

function errorTextOf(result) {
  if (result?.failure?.message) return result.failure.message
  if (result?.rawError) return result.rawError
  return ''
}

function buildRandomParams(fields, now) {
  const params = {}
  for (const field of fields) {
    const ui = getFieldUi(field)
    let input = createRandomInput(field)
    if (ui.input === 'datetime-local') input = formatLocalDateTime(now)
    const checked = validateFieldInput(field, input)
    if (checked.error) return { error: `${field?.identifier || '字段'}：${checked.error}` }
    if (checked.empty) continue
    params[field.identifier] = { value: checked.value }
  }
  if (!Object.keys(params).length) return { error: '物模型未定义可上报的字段' }
  return { params }
}

/**
 * 为某个产品构造请求体工厂：每调用一次都会刷新随机值并生成新的消息 ID。
 */
function createPayloadFactory(target, spec) {
  if (spec.mode === 'fixed') {
    const baseParams = spec.payload?.params
    if (!baseParams || typeof baseParams !== 'object') {
      throw new Error('固定模式缺少请求体 params')
    }
    return () => ({
      id: nextMessageId(),
      version: THING_MODEL_VERSION,
      params: baseParams,
    })
  }

  const model = target.thingModel
  if (!model || typeof model !== 'object') throw new Error('该产品未上传物模型，无法自动生成随机数据')

  if (spec.kind === 'event') {
    const events = Array.isArray(model.events) ? model.events : []
    const event =
      events.find((item) => item?.identifier === spec.eventIdentifier) || events[0] || null
    if (!event) throw new Error('物模型未定义事件')
    const fields = Array.isArray(event.outputData) ? event.outputData : []
    return (now) => {
      const built = buildRandomParams(fields, now)
      if (built.error) throw new Error(built.error)
      return {
        id: nextMessageId(),
        version: THING_MODEL_VERSION,
        params: { [event.identifier]: { value: built.params === undefined ? {} : flattenValues(built.params) } },
      }
    }
  }

  const fields = Array.isArray(model.properties) ? model.properties : []
  if (!fields.length) throw new Error('物模型未定义属性')
  return (now) => {
    const built = buildRandomParams(fields, now)
    if (built.error) throw new Error(built.error)
    return {
      id: nextMessageId(),
      version: THING_MODEL_VERSION,
      params: built.params,
    }
  }
}

function flattenValues(params) {
  const value = {}
  for (const [key, item] of Object.entries(params)) {
    value[key] = item?.value
  }
  return value
}

async function readJsonFile(filePath) {
  const text = await fs.readFile(filePath, 'utf8')
  return JSON.parse(text)
}

export function createBatchEngine({ root = process.cwd(), store, fetchImpl, taskDir = TASK_DIR } = {}) {
  if (!store) throw new Error('批量引擎缺少设备名单存储')
  const baseDir = path.resolve(root, taskDir)
  const configPath = path.resolve(root, CONFIG_FILE)
  const tasks = new Map()
  const history = new Map()
  const httpClient = fetchImpl ? null : createHttpClient()
  const fetcher = fetchImpl || httpClient.request
  const tokenCache = new Map()

  function getCachedToken(key, nowSeconds) {
    const entry = tokenCache.get(key)
    if (!entry) return null
    if (entry.et - TOKEN_EXPIRY_MARGIN_SECONDS <= nowSeconds) {
      tokenCache.delete(key)
      return null
    }
    // 刷新为最近使用（Map 按插入序，删后再插即移到末尾）
    tokenCache.delete(key)
    tokenCache.set(key, entry)
    return entry
  }

  function putCachedToken(key, entry) {
    if (tokenCache.has(key)) {
      tokenCache.delete(key)
    } else if (tokenCache.size >= TOKEN_CACHE_LIMIT) {
      const oldestKey = tokenCache.keys().next().value
      if (oldestKey !== undefined) tokenCache.delete(oldestKey)
    }
    tokenCache.set(key, entry)
  }

  async function ensureDir() {
    await fs.mkdir(baseDir, { recursive: true })
  }

  async function readConfig() {
    try {
      const parsed = await readJsonFile(configPath)
      const systems = Array.isArray(parsed?.systems) ? parsed.systems : []
      return { systems }
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('尚未保存系统配置（data/platforms.json），请先在页面上保存一次')
      throw new Error(`读取系统配置失败：${error?.message || '未知错误'}`)
    }
  }

  function countInlineDevices(devices, kind) {
    let count = 0
    for (const device of Array.isArray(devices) ? devices : []) {
      const selected =
        kind === 'event' ? device?.eventSelected !== false : device?.propertySelected !== false
      if (selected && String(device?.deviceName ?? '').trim()) count += 1
    }
    return count
  }

  /**
   * 解析批量任务的目标产品：文件名单优先，其次退回 platforms.json 内的小名单。
   */
  async function resolveTargets(spec) {
    const config = await readConfig()
    const metas = new Map()
    for (const meta of await store.listProducts()) metas.set(meta.productRowId, meta)

    const targets = []
    const skipped = []
    for (const system of config.systems) {
      if (spec.scope.systemId && system.id !== spec.scope.systemId) continue
      for (const product of Array.isArray(system.products) ? system.products : []) {
        if (spec.scope.productRowIds.length && !spec.scope.productRowIds.includes(product.id)) continue
        const meta = metas.get(product.id) || null
        const count = meta ? meta.count : countInlineDevices(product.devices, spec.kind)
        if (!count) continue

        const label = `${system.name || '未命名系统'} / ${product.name || product.productId || '未命名产品'}`
        const productId = String(product.productId ?? '').trim()
        const productKey = String(product.productKey ?? '').trim()
        if (!productId) {
          skipped.push({ productRowId: product.id, label, count, reason: '产品未填写产品 ID' })
          continue
        }
        if (!productKey) {
          skipped.push({ productRowId: product.id, label, count, reason: '产品未填写产品 Key' })
          continue
        }
        if (!String(system.baseUrl ?? '').trim()) {
          skipped.push({ productRowId: product.id, label, count, reason: '系统未填写平台接口地址' })
          continue
        }
        let validatedBase
        try {
          validatedBase = validateBaseUrl(system.baseUrl)
        } catch (error) {
          skipped.push({
            productRowId: product.id,
            label,
            count,
            reason: error?.message || '平台接口地址不合法',
          })
          continue
        }
        if (spec.mode === 'random' && !product.thingModel) {
          skipped.push({ productRowId: product.id, label, count, reason: '产品未上传物模型' })
          continue
        }

        const target = {
          systemId: system.id,
          systemName: system.name || '',
          baseUrl: validatedBase,
          productRowId: product.id,
          productName: product.name || '',
          productId,
          productKey,
          method: String(product.method || 'sha1').toLowerCase(),
          ttlSeconds: Number(product.ttlSeconds) || 3600,
          thingModel: product.thingModel || null,
          source: meta ? 'file' : 'inline',
          count,
          inlineDevices: meta ? null : (Array.isArray(product.devices) ? product.devices : []),
        }

        try {
          target.payloadFactory = createPayloadFactory(target, spec)
        } catch (error) {
          skipped.push({ productRowId: product.id, label, count, reason: error?.message || '无法构造请求体' })
          continue
        }
        targets.push(target)
      }
    }

    return { targets, skipped }
  }

  async function* iterateTargetDevices(target, kind) {
    if (target.source === 'file') {
      yield* store.iterateDevices(target.productRowId, { kind })
      return
    }
    let batch = []
    for (const device of Array.isArray(target.inlineDevices) ? target.inlineDevices : []) {
      const name = String(device?.deviceName ?? '').trim()
      if (!name) continue
      const selected = kind === 'event' ? device?.eventSelected !== false : device?.propertySelected !== false
      if (!selected) continue
      batch.push({ id: device.id || name, deviceName: name })
      if (batch.length >= 200) {
        yield batch
        batch = []
      }
    }
    if (batch.length) yield batch
  }

  async function sendOne(target, deviceName, payload, { timeoutMs, signal }) {
    // Token 复用：同一设备在 TTL 内（扣除安全边际）直接命中缓存，
    // 循环上报时第二轮起几乎全部命中，省去每台设备的 HMAC 签名开销。
    const nowSeconds = Date.now() / 1000
    const tokenKey = `${target.productId}|${deviceName}|${target.method}|${target.ttlSeconds}`
    let tokenInfo = getCachedToken(tokenKey, nowSeconds)
    if (!tokenInfo) {
      tokenInfo = createDeviceToken({
        productId: target.productId,
        deviceName,
        productKey: target.productKey,
        method: target.method,
        ttlSeconds: target.ttlSeconds,
      })
      if (tokenInfo.et - TOKEN_EXPIRY_MARGIN_SECONDS > nowSeconds) {
        putCachedToken(tokenKey, tokenInfo)
      }
    }
    // URL 用字符串拼接，避免每台设备都重新 new URL + 校验地址
    const topic = buildTopic(target.productId, deviceName, target.kind)
    const url = `${target.baseUrl}${getReportPath(target.kind)}?topic=${encodeURIComponent(topic)}&protocol=http`

    const controller = new AbortController()
    const onAbort = () => controller.abort()
    signal?.addEventListener?.('abort', onAbort, { once: true })
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const startedAt = Date.now()
    let httpStatus = null
    let data = null
    let rawText = ''
    let failure = null

    try {
      const response = await fetcher(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', token: tokenInfo.token },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })
      httpStatus = response.status
      rawText = await response.text()
      try {
        data = rawText ? JSON.parse(rawText) : null
      } catch {
        data = null
      }
      const isRecord = data !== null && typeof data === 'object' && !Array.isArray(data)
      if (!response.ok) {
        const serverError = isRecord && data.error !== undefined ? String(data.error) : ''
        failure = {
          code: 'HTTP_ERROR',
          message: serverError ? `HTTP ${response.status}：${serverError}` : `HTTP ${response.status}`,
        }
      } else if (!isRecord) {
        failure = { code: 'INVALID_RESPONSE', message: '接口返回的不是合法 JSON 对象' }
      } else if (data.errno === undefined) {
        failure = { code: 'INVALID_RESPONSE', message: '响应缺少 errno 字段' }
      } else if (Number(data.errno) !== 0) {
        failure = {
          code: 'ONENET_ERROR',
          message: data.error ? String(data.error) : `平台返回 errno ${data.errno}`,
        }
      }
    } catch (error) {
      if (error?.name === 'AbortError') {
        failure = signal?.aborted
          ? { code: 'ABORTED', message: '任务已停止' }
          : { code: 'TIMEOUT', message: `请求超时（${Math.round(timeoutMs / 1000)} 秒）` }
      } else {
        failure = { code: 'NETWORK_ERROR', message: error?.message || '网络请求失败' }
      }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
    }

    const isRecord = data !== null && typeof data === 'object' && !Array.isArray(data)
    const errno = isRecord && data.errno !== undefined ? data.errno : null
    const rawError = isRecord && data.error !== undefined ? String(data.error) : null
    return {
      ok: !failure,
      httpStatus,
      errno,
      rawError,
      errorLabel: getErrorLabel(rawError),
      hint: getErrorHint(rawError),
      failure,
      durationMs: Math.max(0, Date.now() - startedAt),
      payloadId: payload?.id || '',
      message: errorTextOf({ failure, rawError }),
    }
  }

  function createLimiter(ratePerSecond) {
    return {
      configured: ratePerSecond,
      rate: ratePerSecond,
      nextAt: 0,
      lastThrottleAt: 0,
    }
  }

  async function acquireSlot(task) {
    const limiter = task.limiter
    if (!limiter.configured) return
    const now = Date.now()
    const at = Math.max(now, limiter.nextAt)
    limiter.nextAt = at + 1000 / Math.max(0.2, limiter.rate)
    const wait = at - now
    if (wait > 0) await sleep(wait, task.abort.signal)
  }

  function throttle(task) {
    const limiter = task.limiter
    if (!limiter.configured) return
    limiter.rate = Math.max(1, limiter.rate * 0.6)
    limiter.lastThrottleAt = Date.now()
  }

  function startRateRecovery(task) {
    if (!task.limiter.configured) return null
    const timer = setInterval(() => {
      const limiter = task.limiter
      if (Date.now() - limiter.lastThrottleAt < RATE_THROTTLE_COOLDOWN_MS) return
      if (limiter.rate >= limiter.configured) return
      limiter.rate = Math.min(limiter.configured, limiter.rate * 1.1 + 1)
    }, RATE_RECOVER_INTERVAL_MS)
    timer.unref?.()
    return timer
  }

  function snapshotOf(task) {
    const elapsedMs = Math.max(0, (task.endedAt ? new Date(task.endedAt).getTime() : Date.now()) - task.startedAtMs)
    const done = task.counters.done
    return {
      id: task.id,
      kind: task.kind,
      mode: task.spec.mode,
      status: task.status,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
      endedAt: task.endedAt,
      elapsedMs,
      total: task.total,
      counters: { ...task.counters },
      rate: elapsedMs > 0 ? Math.round((done / elapsedMs) * 1000 * 10) / 10 : 0,
      effectiveRate: Math.round(task.limiter.rate * 10) / 10,
      concurrency: task.spec.concurrency,
      ratePerSecond: task.spec.ratePerSecond,
      repeatIntervalSeconds: task.spec.repeatIntervalSeconds,
      round: task.round,
      roundDone: task.roundDone,
      cursor: { ...task.cursor },
      targetCount: task.targets.length,
      targets: task.targets.map((target) => ({
        productRowId: target.productRowId,
        productName: target.productName,
        systemName: target.systemName,
        productId: target.productId,
        source: target.source,
        count: target.count,
      })),
      skippedTargets: task.skippedTargets,
      failures: task.failures.slice(0, 20),
      failureCount: task.failures.length,
      successSamples: task.successSamples,
      error: task.error || '',
    }
  }

  function persistedOf(task) {
    return {
      id: task.id,
      kind: task.kind,
      spec: task.spec,
      status: task.status,
      startedAt: task.startedAt,
      updatedAt: task.updatedAt,
      endedAt: task.endedAt,
      counters: { ...task.counters },
      round: task.round,
      roundDone: task.roundDone,
      cursor: { ...task.cursor },
      targets: task.targets.map((target) => ({
        productRowId: target.productRowId,
        productName: target.productName,
        systemName: target.systemName,
        productId: target.productId,
        source: target.source,
        count: target.count,
      })),
      skippedTargets: task.skippedTargets,
      failures: task.failures.slice(0, MAX_FAILURE_SAMPLES),
      successSamples: task.successSamples.slice(0, MAX_SUCCESS_SAMPLES),
      error: task.error || '',
    }
  }

  async function persistTask(task, { force = false } = {}) {
    const now = Date.now()
    if (!force && now - task.lastPersistAt < CHECKPOINT_INTERVAL_MS) return
    task.lastPersistAt = now
    task.updatedAt = nowIso()
    try {
      await ensureDir()
      const filePath = path.join(baseDir, `${task.id}.json`)
      const tempPath = `${filePath}.${process.pid}.tmp`
      await fs.writeFile(tempPath, JSON.stringify(persistedOf(task)), 'utf8')
      await fs.rename(tempPath, filePath)
      history.set(task.id, persistedOf(task))
    } catch {
      /* 进度落盘失败不阻断上报 */
    }
  }

  // 失败日志批量写入：高频失败时避免每条都 appendFile，
  // 攒满一批或任务结束时一次性落盘，串行化 flush 防止并发写坏文件。
  function scheduleFailureLogFlush(task) {
    task.failureLogFlush = task.failureLogFlush
      .then(() => doFlushFailureLog(task))
      .catch(() => {})
    return task.failureLogFlush
  }

  async function doFlushFailureLog(task) {
    if (!task.failureLogBuffer || !task.failureLogBuffer.length) return
    const entries = task.failureLogBuffer.splice(0)
    try {
      await ensureDir()
      await fs.appendFile(
        path.join(baseDir, `${task.id}.failures.jsonl`),
        `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`,
        'utf8',
      )
    } catch {
      /* 忽略日志写入失败 */
    }
  }

  function appendFailureLog(task, entry) {
    if (task.failureLogCount >= FAILURE_LOG_LIMIT) return
    task.failureLogCount += 1
    task.failureLogBuffer.push(entry)
    if (task.failureLogBuffer.length >= FAILURE_LOG_FLUSH_EVERY) {
      scheduleFailureLogFlush(task).catch(() => {})
    }
  }

  function recordFailure(task, target, device, result, attempts) {
    const entry = {
      at: nowIso(),
      deviceName: device.deviceName,
      productRowId: target.productRowId,
      productName: target.productName,
      systemName: target.systemName,
      httpStatus: result?.httpStatus ?? null,
      errno: result?.errno ?? null,
      error: result?.message || '',
      errorLabel: result?.errorLabel || '',
      hint: result?.hint || '',
      failureCode: result?.failure?.code || '',
      attempts,
    }
    if (task.failures.length < MAX_FAILURE_SAMPLES) task.failures.push(entry)
    appendFailureLog(task, entry)
  }

  function recordSuccess(task, target, device, result) {
    if (task.successSamples.length >= MAX_SUCCESS_SAMPLES) return
    if (task.counters.ok % 50 !== 1) return
    task.successSamples.push({
      at: nowIso(),
      deviceName: device.deviceName,
      productName: target.productName,
      httpStatus: result?.httpStatus ?? null,
      errno: result?.errno ?? null,
      durationMs: result?.durationMs ?? 0,
      payloadId: result?.payloadId || '',
    })
  }

  async function processDevice(task, target, device) {
    task.counters.inflight += 1
    let attempts = 0
    let result = null
    let settled = false
    const maxAttempts = Math.max(1, task.spec.retryMax + 1)
    try {
      while (attempts < maxAttempts) {
        if (task.abort.signal.aborted) break
        await acquireSlot(task)
        attempts += 1
        let payload
        try {
          payload = target.payloadFactory(new Date())
        } catch (error) {
          task.counters.skipped += 1
          settled = true
          recordFailure(
            task,
            target,
            device,
            { failure: { code: 'PAYLOAD_ERROR', message: error?.message || '生成请求体失败' } },
            attempts,
          )
          return
        }
        result = await sendOne(target, device.deviceName, payload, {
          timeoutMs: task.spec.timeoutMs,
          signal: task.abort.signal,
        })
        if (result.ok) break
        if (result.failure?.code === 'ABORTED') break
        if (!shouldRetryFailure(result) || attempts >= maxAttempts) break
        task.counters.retries += 1
        await sleep(Math.min(3000, 200 * 2 ** (attempts - 1)) + Math.random() * 120, task.abort.signal)
      }

      if (!result || result.failure?.code === 'ABORTED') {
        return
      }
      if (result.ok) {
        task.counters.ok += 1
        settled = true
        recordSuccess(task, target, device, result)
      } else {
        task.counters.fail += 1
        settled = true
        recordFailure(task, target, device, result, attempts)
        if (isThrottleFailure(result)) throttle(task)
      }
    } catch (error) {
      task.counters.fail += 1
      settled = true
      recordFailure(
        task,
        target,
        device,
        { failure: { code: 'INTERNAL_ERROR', message: error?.message || '未知错误' } },
        attempts,
      )
    } finally {
      task.counters.inflight = Math.max(0, task.counters.inflight - 1)
      if (settled) {
        task.counters.done += 1
        task.roundDone += 1
        if (task.counters.done % CHECKPOINT_EVERY === 0) persistTask(task).catch(() => {})
      }
    }
  }

  async function* deviceStream(task) {
    const startIndex = task.cursor.targetIndex || 0
    for (let ti = startIndex; ti < task.targets.length; ti += 1) {
      if (task.abort.signal.aborted) return
      const target = task.targets[ti]
      const skip = ti === startIndex ? task.cursor.deviceOffset || 0 : 0
      let index = 0
      for await (const batch of iterateTargetDevices(target, task.kind)) {
        if (task.abort.signal.aborted) return
        for (const device of batch) {
          const position = index
          index += 1
          if (position < skip) continue
          task.cursor = { targetIndex: ti, deviceOffset: position + 1 }
          yield { target, device }
        }
      }
      task.cursor = { targetIndex: ti + 1, deviceOffset: 0 }
    }
  }

  function waitWhilePaused(task) {
    if (!task.paused || task.abort.signal.aborted) return Promise.resolve()
    return new Promise((resolve) => {
      task.pauseWaiters.push(resolve)
    })
  }

  async function runWorkers(task) {
    const iterator = deviceStream(task)[Symbol.asyncIterator]()
    const workerCount = Math.min(task.spec.concurrency, Math.max(1, task.total))
    const workers = []
    for (let i = 0; i < workerCount; i += 1) {
      workers.push(
        (async () => {
          for (;;) {
            if (task.abort.signal.aborted) return
            if (task.paused) {
              await waitWhilePaused(task)
              continue
            }
            let next
            try {
              next = await iterator.next()
            } catch (error) {
              task.error = error?.message || '读取设备名单失败'
              return
            }
            if (next.done) return
            if (task.abort.signal.aborted) return
            await processDevice(task, next.value.target, next.value.device)
          }
        })(),
      )
    }
    await Promise.all(workers)
  }

  async function finalize(task, status, error = '') {
    task.status = status
    task.error = error
    task.endedAt = nowIso()
    task.updatedAt = task.endedAt
    if (task.rateTimer) clearInterval(task.rateTimer)
    task.rateTimer = null
    for (const resolve of task.pauseWaiters.splice(0)) resolve()
    await doFlushFailureLog(task)
    await persistTask(task, { force: true })
    tasks.delete(task.id)
  }

  async function runTask(task) {
    try {
      for (;;) {
        await runWorkers(task)
        if (task.abort.signal.aborted) {
          await finalize(task, task.status === 'paused' ? 'paused' : 'stopped')
          return
        }
        if (task.paused) {
          await finalize(task, 'paused')
          return
        }
        const interval = task.spec.repeatIntervalSeconds
        if (!interval || interval <= 0) {
          await finalize(task, 'completed')
          return
        }
        // 本轮跑完：先落盘进度，再等待间隔后进入下一轮（循环上报）
        task.roundDone = task.total
        await persistTask(task, { force: true })
        await sleep(interval * 1000, task.abort.signal)
        if (task.abort.signal.aborted) {
          await finalize(task, 'stopped')
          return
        }
        if (task.paused) await waitWhilePaused(task)
        if (task.abort.signal.aborted) {
          await finalize(task, 'stopped')
          return
        }
        task.round += 1
        task.roundDone = 0
        task.cursor = { targetIndex: 0, deviceOffset: 0 }
      }
    } catch (error) {
      await finalize(task, 'failed', error?.message || '任务异常结束')
    }
  }

  async function createRuntime(persisted) {
    const spec = normalizeSpec(persisted.spec)
    const { targets, skipped } = await resolveTargets(spec)
    const total = targets.reduce((sum, target) => sum + target.count, 0)
    const task = {
      id: persisted.id,
      kind: spec.kind,
      spec,
      status: 'running',
      total,
      counters: {
        done: 0,
        ok: 0,
        fail: 0,
        skipped: 0,
        retries: 0,
        ...(persisted.counters || {}),
        inflight: 0,
      },
      round: persisted.round || 1,
      roundDone: persisted.roundDone || 0,
      cursor: persisted.cursor || { targetIndex: 0, deviceOffset: 0 },
      targets,
      skippedTargets: skipped,
      failures: Array.isArray(persisted.failures) ? persisted.failures.slice(0, MAX_FAILURE_SAMPLES) : [],
      successSamples: Array.isArray(persisted.successSamples) ? persisted.successSamples.slice(0, MAX_SUCCESS_SAMPLES) : [],
      startedAt: persisted.startedAt || nowIso(),
      startedAtMs: persisted.startedAt ? new Date(persisted.startedAt).getTime() : Date.now(),
      updatedAt: nowIso(),
      endedAt: null,
      lastPersistAt: 0,
      failureLogCount: 0,
      failureLogBuffer: [],
      failureLogFlush: Promise.resolve(),
      abort: new AbortController(),
      paused: false,
      pauseWaiters: [],
      limiter: createLimiter(spec.ratePerSecond),
      rateTimer: null,
      error: '',
    }
    task.targets = targets.map((target) => ({ ...target, kind: spec.kind }))
    return task
  }

  function assertNoConflictingTask(kind, ignoreId = '') {
    for (const task of tasks.values()) {
      if (task.id === ignoreId) continue
      if (task.kind === kind && ACTIVE_STATUSES.has(task.status)) {
        throw new Error(`已有${kind === 'event' ? '事件' : '属性'}上报任务在运行，请先停止或等待完成`)
      }
    }
  }

  async function preview(rawSpec) {
    const spec = normalizeSpec(rawSpec)
    const { targets, skipped } = await resolveTargets(spec)
    const list = targets.map((target) => ({
      productRowId: target.productRowId,
      productId: target.productId,
      productName: target.productName,
      systemName: target.systemName,
      source: target.source,
      count: target.count,
    }))
    return {
      kind: spec.kind,
      mode: spec.mode,
      total: targets.reduce((sum, target) => sum + target.count, 0),
      products: list,
      skipped,
      concurrency: spec.concurrency,
      ratePerSecond: spec.ratePerSecond,
    }
  }

  async function start(rawSpec) {
    const spec = normalizeSpec(rawSpec)
    assertNoConflictingTask(spec.kind)
    const persisted = {
      id: createTaskId(),
      spec,
      counters: null,
      cursor: { targetIndex: 0, deviceOffset: 0 },
      startedAt: nowIso(),
    }
    const task = await createRuntime(persisted)
    if (!task.targets.length) {
      const reasons = task.skippedTargets.map((item) => `${item.label}：${item.reason}`).join('；')
      throw new Error(reasons ? `没有可上报的设备：${reasons}` : '所选范围内没有勾选上报的设备')
    }
    tasks.set(task.id, task)
    task.rateTimer = startRateRecovery(task)
    persistTask(task, { force: true }).catch(() => {})
    runTask(task).catch(() => {})
    return snapshotOf(task)
  }

  function getRuntime(id) {
    return tasks.get(id) || null
  }

  async function loadPersisted(id) {
    if (history.has(id)) return history.get(id)
    try {
      const parsed = await readJsonFile(path.join(baseDir, `${id}.json`))
      if (!parsed?.id) return null
      history.set(id, parsed)
      return parsed
    } catch {
      return null
    }
  }

  async function status(id) {
    const task = getRuntime(id)
    if (task) return snapshotOf(task)
    const persisted = await loadPersisted(id)
    if (!persisted) return null
    return {
      ...persisted,
      elapsedMs: persisted.startedAt
        ? Math.max(0, new Date(persisted.endedAt || Date.now()).getTime() - new Date(persisted.startedAt).getTime())
        : 0,
      total: (persisted.targets || []).reduce((sum, target) => sum + (target.count || 0), 0),
      targets: persisted.targets || [],
      failureCount: (persisted.failures || []).length,
    }
  }

  async function pause(id) {
    const task = getRuntime(id)
    if (!task) throw new Error('任务不存在或已结束')
    if (task.status !== 'running') return snapshotOf(task)
    task.paused = true
    task.status = 'paused'
    await persistTask(task, { force: true })
    if (task.counters.inflight === 0) {
      for (const resolve of task.pauseWaiters.splice(0)) resolve()
    }
    return snapshotOf(task)
  }

  async function resume(id) {
    const running = getRuntime(id)
    if (running && running.status === 'running') return snapshotOf(running)
    if (running && running.status === 'paused') {
      assertNoConflictingTask(running.kind, running.id)
      running.paused = false
      running.status = 'running'
      running.endedAt = null
      for (const resolve of running.pauseWaiters.splice(0)) resolve()
      await persistTask(running, { force: true })
      return snapshotOf(running)
    }
    if (running) {
      // 已停止的任务还在收尾，等它把进度落盘后再按断点重启
      for (let i = 0; i < 150 && getRuntime(id); i += 1) await sleep(20)
    }

    const persisted = await loadPersisted(id)
    if (!persisted) throw new Error('任务记录不存在')
    if (persisted.status === 'completed') throw new Error('任务已完成，无需继续')
    assertNoConflictingTask(persisted.kind || normalizeSpec(persisted.spec).kind, id)

    const task = await createRuntime(persisted)
    // 续传时回退少量偏移：宁可重复上报几台，也不漏报中断瞬间在途的设备
    const overlap = Math.max(0, task.spec.concurrency * 2)
    task.cursor = {
      targetIndex: task.cursor.targetIndex || 0,
      deviceOffset: Math.max(0, (task.cursor.deviceOffset || 0) - overlap),
    }
    task.startedAtMs = persisted.startedAt ? new Date(persisted.startedAt).getTime() : Date.now()
    tasks.set(task.id, task)
    task.rateTimer = startRateRecovery(task)
    persistTask(task, { force: true }).catch(() => {})
    runTask(task).catch(() => {})
    return snapshotOf(task)
  }

  async function stop(id) {
    const task = getRuntime(id)
    if (!task) {
      const persisted = await loadPersisted(id)
      if (!persisted) throw new Error('任务不存在')
      if (ACTIVE_STATUSES.has(persisted.status)) {
        persisted.status = 'stopped'
        persisted.endedAt = nowIso()
        history.set(id, persisted)
        await ensureDir()
        await fs.writeFile(path.join(baseDir, `${id}.json`), JSON.stringify(persisted), 'utf8')
      }
      return { ...persisted, status: 'stopped' }
    }
    task.abort.abort()
    task.paused = false
    task.status = 'stopped'
    for (const resolve of task.pauseWaiters.splice(0)) resolve()
    if (task.counters.inflight === 0) {
      await finalize(task, 'stopped')
    } else {
      await persistTask(task, { force: true })
    }
    return snapshotOf(task)
  }

  async function list() {
    const items = []
    for (const task of tasks.values()) items.push(snapshotOf(task))
    try {
      const entries = await fs.readdir(baseDir)
      const files = entries.filter((name) => name.endsWith('.json') && !name.endsWith('.failures.json'))
      const loaded = []
      for (const file of files) {
        try {
          const parsed = await readJsonFile(path.join(baseDir, file))
          if (parsed?.id && !tasks.has(parsed.id)) loaded.push(parsed)
        } catch {
          /* 忽略损坏的任务文件 */
        }
      }
      loaded.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
      for (const persisted of loaded.slice(0, 20)) {
        items.push({
          id: persisted.id,
          kind: persisted.kind || persisted.spec?.kind || 'property',
          mode: persisted.spec?.mode || 'random',
          status: persisted.status,
          startedAt: persisted.startedAt,
          endedAt: persisted.endedAt,
          total: (persisted.targets || []).reduce((sum, target) => sum + (target.count || 0), 0),
          counters: persisted.counters || { done: 0, ok: 0, fail: 0, skipped: 0 },
          failureCount: (persisted.failures || []).length,
        })
      }
    } catch {
      /* 目录不存在时忽略 */
    }
    items.sort((a, b) => String(b.startedAt || '').localeCompare(String(a.startedAt || '')))
    return items
  }

  async function report(id) {
    const snapshot = await status(id)
    if (!snapshot) throw new Error('任务记录不存在')
    let failures = snapshot.failures || []
    try {
      const text = await fs.readFile(path.join(baseDir, `${id}.failures.jsonl`), 'utf8')
      failures = text
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return null
          }
        })
        .filter(Boolean)
    } catch {
      /* 没有失败日志文件时使用内存样本 */
    }
    return {
      ...snapshot,
      failures,
      generatedAt: nowIso(),
    }
  }

  async function init() {
    await ensureDir()
    try {
      const entries = await fs.readdir(baseDir)
      const files = entries
        .filter((name) => name.endsWith('.json') && !name.includes('.failures.'))
        .sort()
      if (files.length > TASK_FILE_KEEP) {
        for (const file of files.slice(0, files.length - TASK_FILE_KEEP)) {
          await fs.rm(path.join(baseDir, file), { force: true }).catch(() => {})
        }
      }
      for (const file of files.slice(-TASK_FILE_KEEP)) {
        try {
          const parsed = await readJsonFile(path.join(baseDir, file))
          if (!parsed?.id) continue
          if (parsed.status === 'running') {
            parsed.status = 'interrupted'
            await fs.writeFile(path.join(baseDir, file), JSON.stringify(parsed), 'utf8')
          }
          history.set(parsed.id, parsed)
        } catch {
          /* 忽略损坏任务文件 */
        }
      }
    } catch {
      /* 目录不可读时忽略 */
    }
    registerShutdown(async () => {
      for (const task of tasks.values()) {
        if (!ACTIVE_STATUSES.has(task.status)) continue
        try {
          task.abort.abort()
          task.status = 'interrupted'
          task.error = '进程被中断，可从断点继续'
          await doFlushFailureLog(task)
          await persistTask(task, { force: true })
        } catch {
          /* 忽略落盘失败 */
        }
      }
    })
    return { tasks: history.size }
  }

  return {
    init,
    preview,
    start,
    status,
    list,
    pause,
    resume,
    stop,
    report,
    activeCount: () => tasks.size,
  }
}