function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve()
      return
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, ms)
    function cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
    function onAbort() {
      cleanup()
      resolve()
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * 受限并发的任务执行器：任务由迭代器惰性产生，内存只保留并发数级别的工作项，
 * 支持中止与指数退避重试，避免一次性为百万级目标建数组或并发打满连接。
 */
export async function runLimited(createIterator, worker, options = {}) {
  const {
    concurrency = 8,
    signal,
    maxRetries = 2,
    retryDelayMs = 300,
    shouldRetry = () => false,
    onSettled,
  } = options

  const iterator = createIterator()
  const limit = Math.max(1, Math.min(64, Math.floor(concurrency) || 1))
  let okCount = 0
  let failCount = 0
  let aborted = false

  async function runOne(item) {
    let attempt = 0
    for (;;) {
      if (signal?.aborted) {
        aborted = true
        return null
      }
      const result = await worker(item)
      if (!shouldRetry(result) || attempt >= maxRetries) return result
      attempt += 1
      await sleep(retryDelayMs * 2 ** (attempt - 1), signal)
      if (signal?.aborted) {
        aborted = true
        return null
      }
    }
  }

  async function workerLoop() {
    for (;;) {
      if (signal?.aborted) {
        aborted = true
        return
      }
      const next = iterator.next()
      if (next.done) return
      const result = await runOne(next.value)
      if (!result) {
        aborted = true
        return
      }
      if (result.ok) okCount += 1
      else failCount += 1
      onSettled?.(result)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => workerLoop()))
  return { okCount, failCount, aborted }
}