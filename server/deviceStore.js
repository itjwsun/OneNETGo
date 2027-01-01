import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import readline from 'node:readline'

/**
 * 设备名单存储：每个产品一个 NDJSON 文件（一行一台设备），
 * 百万级设备时不必整体读入内存，可按行流式扫描、分页与断点续扫。
 *
 * 目录结构（默认 data/devices）：
 *   <slug>.ndjson      设备名单，一行 {"i":"设备行ID","n":"设备名称"}
 *   <slug>.meta.json   { productRowId, systemId, count, 默认属性/事件选中, updatedAt }
 *   <slug>.flags.json  { "<设备名称>": { "p": false } }  仅保存与默认值不同的设备
 */

const DEFAULT_DIR = 'data/devices'
const MAX_DEVICES_PER_PRODUCT = 5_000_000
const PAGE_LIMIT_MAX = 500

function hashOf(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex').slice(0, 8)
}

export function rosterSlug(productRowId) {
  const raw = String(productRowId ?? '').trim()
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 48)
  return `${safe || 'product'}-${hashOf(raw)}`
}

function parseLine(line) {
  const text = String(line ?? '').trim()
  if (!text) return null
  if (text.startsWith('{')) {
    try {
      const record = JSON.parse(text)
      const name = String(record.n ?? record.deviceName ?? record.name ?? '').trim()
      if (!name) return null
      return { id: String(record.i ?? record.id ?? '').trim(), name }
    } catch {
      return null
    }
  }
  return { id: '', name: text }
}

/**
 * 从导入文本里取设备名称，兼容：
 * - 一行一个名称
 * - NDJSON（{"deviceName":"x"} / {"n":"x"}）
 * - 单列 CSV（含表头 deviceName / 设备名称 时自动跳过）
 */
function extractDeviceName(rawLine) {
  let text = String(rawLine ?? '')
  if (!text) return ''
  text = text.replace(/^\uFEFF/, '').trim()
  if (!text) return ''
  if (text.startsWith('{')) {
    try {
      const record = JSON.parse(text)
      const value = record?.deviceName ?? record?.n ?? record?.name ?? record?.设备名称
      return value === undefined || value === null ? '' : String(value).trim()
    } catch {
      return ''
    }
  }
  if (text.includes(',') || text.includes('\t')) {
    const cell = text.split(/[,\t]/)[0]
    return cell.replace(/^"|"$/g, '').trim()
  }
  return text
}

function isHeaderName(name) {
  const lower = String(name ?? '').trim().toLowerCase()
  return lower === 'devicename' || lower === 'device_name' || lower === '设备名称' || lower === '设备名'
}

async function fileExists(filePath) {
  try {
    await fsp.access(filePath)
    return true
  } catch {
    return false
  }
}

async function writeFileAtomic(filePath, content) {
  const tempPath = `${filePath}.${process.pid}.tmp`
  await fsp.mkdir(path.dirname(filePath), { recursive: true })
  await fsp.writeFile(tempPath, content, 'utf8')
  await fsp.rename(tempPath, filePath)
}

const WRITE_BUFFER_BYTES = 64 * 1024

/**
 * 带缓冲与背压的写行器：攒满 bufferBytes 才真正落盘，底层流返回 false 时等待 drain。
 * 百万级导入时把“每台设备一次 write + await”降为“每 64KB 一次”，
 * 大幅减少 syscall 与 Promise 调度开销，同时避免无界内存缓冲。
 */
function createBufferedWriter(writer, { bufferBytes = WRITE_BUFFER_BYTES } = {}) {
  let buffer = ''
  let writeError = null
  let draining = null
  writer.on('error', (error) => {
    writeError = error
  })

  async function flush() {
    if (writeError) throw writeError
    if (!buffer) return
    const chunk = buffer
    buffer = ''
    const ok = writer.write(chunk)
    if (!ok) {
      if (!draining) {
        draining = new Promise((resolve) => {
          writer.once('drain', () => {
            draining = null
            resolve()
          })
        })
      }
      await draining
    }
  }

  function push(chunk) {
    if (writeError) return Promise.reject(writeError)
    buffer += chunk
    return buffer.length < bufferBytes ? Promise.resolve() : flush()
  }

  async function end() {
    await flush()
    if (writeError) throw writeError
    await new Promise((resolve, reject) => {
      writer.end((error) => (error ? reject(error) : resolve()))
    })
    if (writeError) throw writeError
  }

  return { push, flush, end }
}

async function forEachLine(filePath, onLine) {
  const stream = fs.createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 })
  const reader = readline.createInterface({ input: stream, crlfDelay: Infinity })
  let index = 0
  let stopped = false
  try {
    for await (const line of reader) {
      index += 1
      const keepGoing = onLine(line, index)
      if (keepGoing === false) {
        stopped = true
        break
      }
    }
  } finally {
    reader.close()
    stream.destroy()
  }
  return { lines: index, stopped }
}

export function createDeviceStore({ root = process.cwd(), dir = DEFAULT_DIR } = {}) {
  const baseDir = path.resolve(root, dir)
  const queues = new Map()

  function enqueue(key, task) {
    const previous = queues.get(key) || Promise.resolve()
    const next = previous.then(task, task)
    queues.set(
      key,
      next.catch(() => {}).finally(() => {
        if (queues.get(key) === next) queues.delete(key)
      }),
    )
    return next
  }

  function pathsOf(productRowId) {
    const slug = rosterSlug(productRowId)
    return {
      slug,
      roster: path.join(baseDir, `${slug}.ndjson`),
      meta: path.join(baseDir, `${slug}.meta.json`),
      flags: path.join(baseDir, `${slug}.flags.json`),
    }
  }

  async function readMeta(productRowId) {
    const { meta } = pathsOf(productRowId)
    try {
      const text = await fsp.readFile(meta, 'utf8')
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object') return null
      return {
        productRowId: String(parsed.productRowId ?? productRowId),
        systemId: String(parsed.systemId ?? ''),
        count: Math.max(0, Number(parsed.count) || 0),
        defaultPropertySelected: parsed.defaultPropertySelected !== false,
        defaultEventSelected: parsed.defaultEventSelected !== false,
        updatedAt: parsed.updatedAt || null,
      }
    } catch {
      return null
    }
  }

  async function readFlags(productRowId) {
    const { flags } = pathsOf(productRowId)
    try {
      const text = await fsp.readFile(flags, 'utf8')
      const parsed = JSON.parse(text)
      return parsed && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }

  async function hasRoster(productRowId) {
    const { roster, meta } = pathsOf(productRowId)
    const metaInfo = await readMeta(productRowId)
    if (!metaInfo) return false
    return fileExists(roster)
  }

  async function writeMeta(productRowId, meta) {
    const { meta: metaPath } = pathsOf(productRowId)
    await writeFileAtomic(metaPath, JSON.stringify(meta))
  }

  async function readExistingNames(productRowId) {
    const { roster } = pathsOf(productRowId)
    if (!(await fileExists(roster))) return new Set()
    const names = new Set()
    await forEachLine(roster, (line) => {
      const record = parseLine(line)
      if (record?.name) names.add(record.name)
      return true
    })
    return names
  }

  /**
   * 导入设备名单。
   * @param {string} productRowId 产品行 ID
   * @param {AsyncIterable<string>|Iterable<string>|string} source 文本行、字符串或行迭代器
   * @param {{mode?: 'append'|'replace', systemId?: string, defaultPropertySelected?: boolean,
   *          defaultEventSelected?: boolean, maxDevices?: number}} [options]
   */
  async function importDevices(productRowId, source, options = {}) {
    const key = String(productRowId ?? '').trim()
    if (!key) throw new Error('缺少产品标识')
    const mode = options.mode === 'replace' ? 'replace' : 'append'
    const maxDevices = Math.min(
      MAX_DEVICES_PER_PRODUCT,
      Math.max(1, Number(options.maxDevices) || MAX_DEVICES_PER_PRODUCT),
    )

    return enqueue(key, async () => {
      const { roster, flags } = pathsOf(key)
      await fsp.mkdir(baseDir, { recursive: true })

      const existing = mode === 'replace' ? new Set() : await readExistingNames(key)
      const names = existing
      const tempPath = `${roster}.${process.pid}.tmp`
      if (mode === 'append' && (await fileExists(roster))) {
        await fsp.copyFile(roster, tempPath)
      }
      const writer = fs.createWriteStream(tempPath, {
        encoding: 'utf8',
        flags: mode === 'append' ? 'a' : 'w',
      })
      const buffered = createBufferedWriter(writer)

      let imported = 0
      let duplicated = 0
      let skippedHeader = 0
      let lines = 0

      try {
        for await (const rawLine of toLineIterable(source)) {
          lines += 1
          if (lines > maxDevices * 4 + 1000) throw new Error('导入行数异常，请检查文件内容')
          const name = extractDeviceName(rawLine)
          if (!name) continue
          if (isHeaderName(name)) {
            skippedHeader += 1
            continue
          }
          if (names.has(name)) {
            duplicated += 1
            continue
          }
          if (names.size >= maxDevices) throw new Error(`设备数量超过上限 ${maxDevices} 台`)
          names.add(name)
          imported += 1
          await buffered.push(`${JSON.stringify({ i: '', n: name })}\n`)
        }
        await buffered.end()
        await fsp.rename(tempPath, roster)
      } catch (error) {
        writer.destroy()
        await fsp.rm(tempPath, { force: true }).catch(() => {})
        throw error
      }

      const meta = {
        productRowId: key,
        systemId: String(options.systemId ?? ''),
        count: names.size,
        defaultPropertySelected: options.defaultPropertySelected !== false,
        defaultEventSelected: options.defaultEventSelected !== false,
        updatedAt: new Date().toISOString(),
      }
      if (mode === 'replace') await fsp.rm(flags, { force: true }).catch(() => {})
      await writeMeta(key, meta)

      return { imported, duplicated, skippedHeader, total: meta.count, mode, lines }
    })
  }

  /**
   * 用浏览器当前设备列表覆盖服务端名单文件（保持选择标记）。
   */
  async function replaceDevices(productRowId, devices, options = {}) {
    const key = String(productRowId ?? '').trim()
    if (!key) throw new Error('缺少产品标识')
    const list = Array.isArray(devices) ? devices : []
    const names = []
    const overrides = {}
    for (const device of list) {
      const name = String(device?.deviceName ?? device?.name ?? '').trim()
      if (!name) continue
      names.push(name)
      const propertySelected = device?.propertySelected !== false
      const eventSelected = device?.eventSelected !== false
      if (!propertySelected || !eventSelected) {
        overrides[name] = { p: propertySelected, e: eventSelected }
      }
    }

    return enqueue(key, async () => {
      const { roster, flags } = pathsOf(key)
      await fsp.mkdir(baseDir, { recursive: true })
      const tempPath = `${roster}.${process.pid}.tmp`
      const stream = fs.createWriteStream(tempPath, { encoding: 'utf8' })
      const buffered = createBufferedWriter(stream)
      const seen = new Set()
      try {
        for (const name of names) {
          if (seen.has(name)) continue
          seen.add(name)
          await buffered.push(`${JSON.stringify({ i: '', n: name })}\n`)
        }
        await buffered.end()
        await fsp.rename(tempPath, roster)
      } catch (error) {
        stream.destroy()
        await fsp.rm(tempPath, { force: true }).catch(() => {})
        throw error
      }

      const meta = {
        productRowId: key,
        systemId: String(options.systemId ?? ''),
        count: seen.size,
        defaultPropertySelected: true,
        defaultEventSelected: true,
        updatedAt: new Date().toISOString(),
      }
      await writeMeta(key, meta)
      await writeFileAtomic(flags, JSON.stringify(overrides))
      return { total: seen.size, overrides: Object.keys(overrides).length }
    })
  }

  function effectiveFlags(record, meta, overrides) {
    const override = overrides[record.name] || null
    const propertySelected = override && override.p !== undefined
      ? override.p !== false
      : meta.defaultPropertySelected !== false
    const eventSelected = override && override.e !== undefined
      ? override.e !== false
      : meta.defaultEventSelected !== false
    return { propertySelected, eventSelected }
  }

  /**
   * 分页读取设备名单。query 非空时会全量扫描（百万级约 1 秒内）。
   */
  async function readPage(productRowId, { offset = 0, limit = 40, query = '' } = {}) {
    const key = String(productRowId ?? '').trim()
    const meta = await readMeta(key)
    if (!meta) return { total: 0, offset: 0, limit: 0, items: [], scanned: 0, hasMore: false }

    const pageLimit = Math.min(PAGE_LIMIT_MAX, Math.max(1, Number(limit) || 40))
    const start = Math.max(0, Number(offset) || 0)
    const keyword = String(query ?? '').trim().toLowerCase()
    const { roster } = pathsOf(key)
    if (!(await fileExists(roster))) {
      return { total: 0, offset: start, limit: pageLimit, items: [], scanned: 0, hasMore: false }
    }

    const overrides = await readFlags(key)
    const items = []
    let matched = 0
    let scanned = 0
    await forEachLine(roster, (line) => {
      const record = parseLine(line)
      if (!record) return true
      scanned += 1
      if (keyword && !record.name.toLowerCase().includes(keyword)) return true
      matched += 1
      if (matched > start && items.length < pageLimit) {
        items.push({
          id: record.id || `line-${scanned}`,
          deviceName: record.name,
          ...effectiveFlags(record, meta, overrides),
        })
      }
      if (!keyword && items.length >= pageLimit) return false
      return true
    })

    const total = keyword ? matched : meta.count
    return {
      total,
      offset: start,
      limit: pageLimit,
      items,
      scanned,
      hasMore: start + items.length < total,
    }
  }

  /**
   * 流式遍历设备，返回按批次的数组。kind 用于过滤未勾选该上报类型的设备。
   */
  async function* iterateDevices(productRowId, { kind = 'property', batchSize = 200 } = {}) {
    const key = String(productRowId ?? '').trim()
    const meta = await readMeta(key)
    if (!meta) return
    const { roster } = pathsOf(key)
    if (!(await fileExists(roster))) return
    const overrides = await readFlags(key)

    let batch = []
    const flush = function* () {
      if (batch.length) {
        const chunk = batch
        batch = []
        yield chunk
      }
    }

    const stream = fs.createReadStream(roster, { encoding: 'utf8', highWaterMark: 1 << 20 })
    const reader = readline.createInterface({ input: stream, crlfDelay: Infinity })
    try {
      for await (const line of reader) {
        const record = parseLine(line)
        if (!record) continue
        const flags = effectiveFlags(record, meta, overrides)
        const selected = kind === 'event' ? flags.eventSelected : flags.propertySelected
        if (!selected) continue
        batch.push({ id: record.id || record.name, deviceName: record.name })
        if (batch.length >= batchSize) yield* flush()
      }
      yield* flush()
    } finally {
      reader.close()
      stream.destroy()
    }
  }

  async function setDefaults(productRowId, { propertySelected, eventSelected } = {}) {
    const key = String(productRowId ?? '').trim()
    return enqueue(key, async () => {
      const meta = await readMeta(key)
      if (!meta) throw new Error('该产品还没有服务端设备名单')
      const next = {
        ...meta,
        defaultPropertySelected:
          propertySelected === undefined ? meta.defaultPropertySelected : propertySelected !== false,
        defaultEventSelected:
          eventSelected === undefined ? meta.defaultEventSelected : eventSelected !== false,
        updatedAt: new Date().toISOString(),
      }
      await writeMeta(key, next)
      return next
    })
  }

  /**
   * 更新单台设备的选择标记（稀疏覆盖，不重写名单文件）。
   */
  async function setDeviceFlags(productRowId, updates) {
    const key = String(productRowId ?? '').trim()
    const list = Array.isArray(updates) ? updates : []
    return enqueue(key, async () => {
      const meta = await readMeta(key)
      if (!meta) throw new Error('该产品还没有服务端设备名单')
      const { flags } = pathsOf(key)
      const overrides = await readFlags(key)
      for (const update of list) {
        const name = String(update?.deviceName ?? update?.name ?? '').trim()
        if (!name) continue
        const current = overrides[name] || {}
        const propertySelected =
          update.propertySelected === undefined
            ? current.p === undefined
              ? meta.defaultPropertySelected
              : current.p !== false
            : update.propertySelected !== false
        const eventSelected =
          update.eventSelected === undefined
            ? current.e === undefined
              ? meta.defaultEventSelected
              : current.e !== false
            : update.eventSelected !== false
        if (
          propertySelected === meta.defaultPropertySelected &&
          eventSelected === meta.defaultEventSelected
        ) {
          delete overrides[name]
        } else {
          overrides[name] = { p: propertySelected, e: eventSelected }
        }
      }
      await writeFileAtomic(flags, JSON.stringify(overrides))
      return { overrides: Object.keys(overrides).length }
    })
  }

  async function removeRoster(productRowId) {
    const key = String(productRowId ?? '').trim()
    return enqueue(key, async () => {
      const { roster, meta, flags } = pathsOf(key)
      await Promise.all([
        fsp.rm(roster, { force: true }),
        fsp.rm(meta, { force: true }),
        fsp.rm(flags, { force: true }),
      ])
      return { removed: true }
    })
  }

  async function listProducts() {
    let entries = []
    try {
      entries = await fsp.readdir(baseDir)
    } catch {
      return []
    }
    const list = []
    for (const entry of entries) {
      if (!entry.endsWith('.meta.json')) continue
      try {
        const parsed = JSON.parse(await fsp.readFile(path.join(baseDir, entry), 'utf8'))
        list.push({
          productRowId: String(parsed.productRowId ?? ''),
          systemId: String(parsed.systemId ?? ''),
          count: Math.max(0, Number(parsed.count) || 0),
          defaultPropertySelected: parsed.defaultPropertySelected !== false,
          defaultEventSelected: parsed.defaultEventSelected !== false,
          updatedAt: parsed.updatedAt || null,
        })
      } catch {
        /* 忽略损坏的元数据文件 */
      }
    }
    return list
  }

  return {
    dir: baseDir,
    pathsOf,
    readMeta,
    readFlags,
    hasRoster,
    importDevices,
    replaceDevices,
    readPage,
    iterateDevices,
    setDefaults,
    setDeviceFlags,
    removeRoster,
    listProducts,
    maxDevices: MAX_DEVICES_PER_PRODUCT,
  }
}

function toLineIterable(source) {
  if (typeof source === 'string') {
    return (function* () {
      yield* source.split(/\r?\n/)
    })()
  }
  return source
}