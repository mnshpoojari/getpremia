/**
 * @template T
 * @param {(attempt: number) => Promise<T>} run
 * @param {{ maxRetries?: number, baseDelayMs?: number, isRetryable?: (error: unknown) => boolean, wait?: (ms: number) => Promise<void> }} [options]
 * @returns {Promise<T>}
 */
export async function retryAIRequest(run, options = {}) {
  const { maxRetries = 2, baseDelayMs = 250, wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = options
  const isRetryable = options.isRetryable ?? (() => true)
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) await wait(baseDelayMs * (2 ** (attempt - 1)))
    try {
      return await run(attempt)
    } catch (error) {
      if (attempt >= maxRetries || !isRetryable(error)) throw error
    }
  }
}
