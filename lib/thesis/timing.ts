import { AsyncLocalStorage } from 'node:async_hooks'
import { GeminiSemaphore } from './geminiLimiter.js'

type Stage = { ms: number; calls: number; first: number; last: number }
type GeminiCall = { purpose: string; status: number | string; latency_ms: number; count: number; purpose_count: number }

// Collects wall-clock timings per named stage for one request.
// `ms` is the summed time of every call in the stage; `wall` is first start to last end,
// so parallel calls show up as wall < ms.
export class StageTimer {
  private stages: Record<string, Stage> = {}
  private startedAt = Date.now()
  readonly quotaHits: string[] = []
  readonly thinkingTokens: Record<string, number> = {}
  readonly flags: Record<string, unknown> = {}
  private geminiCalls: GeminiCall[] = []
  private static geminiSemaphore = new GeminiSemaphore(3)

  async withGeminiSlot<T>(fn: () => Promise<T>): Promise<T> {
    return StageTimer.geminiSemaphore.withSlot(fn)
  }

  recordGeminiCall(purpose: string, status: number | string, latencyMs: number) {
    const purposeCount = this.geminiCalls.filter(call => call.purpose === purpose).length + 1
    const count = this.geminiCalls.length + 1
    const call = { purpose, status, latency_ms: latencyMs, count, purpose_count: purposeCount }
    this.geminiCalls.push(call)
    if (status === 429 || status === '429') console.error('[gemini-429]', JSON.stringify(call))
    console.info('[gemini-call]', JSON.stringify(call))
  }

  async time<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const start = Date.now()
    try {
      return await fn()
    } finally {
      this.add(name, start, Date.now())
    }
  }

  add(name: string, start: number, end: number) {
    const s = this.stages[name] ?? (this.stages[name] = { ms: 0, calls: 0, first: start, last: end })
    s.ms += end - start
    s.calls++
    s.first = Math.min(s.first, start)
    s.last = Math.max(s.last, end)
  }

  noteQuota(model: string) {
    this.quotaHits.push(model)
  }

  noteThinking(label: string, tokens: number) {
    this.thinkingTokens[label] = (this.thinkingTokens[label] ?? 0) + tokens
  }

  summary() {
    const stages: Record<string, { ms: number; wall: number; calls: number }> = {}
    for (const [name, s] of Object.entries(this.stages)) {
      stages[name] = { ms: s.ms, wall: s.last - s.first, calls: s.calls }
    }
    return {
      stages,
      quota_hits: this.quotaHits,
      flags: this.flags,
      thinking_tokens: this.thinkingTokens,
      gemini_calls: this.geminiCalls,
      total_ms: Date.now() - this.startedAt,
    }
  }

  logGeminiSummary() {
    const byPurpose: Record<string, number> = {}
    const errors: Array<{ purpose: string; status: number | string }> = []
    for (const call of this.geminiCalls) {
      byPurpose[call.purpose] = (byPurpose[call.purpose] ?? 0) + 1
      if (call.status === 'error' || (typeof call.status === 'number' && call.status >= 400)) errors.push({ purpose: call.purpose, status: call.status })
    }
    console.info('[gemini-calls] total=' + this.geminiCalls.length + ' by_purpose=' + JSON.stringify(byPurpose) + ' errors=' + JSON.stringify(errors))
  }
}

const store = new AsyncLocalStorage<StageTimer>()

export function runWithTimer<T>(timer: StageTimer, fn: () => Promise<T>): Promise<T> {
  return store.run(timer, fn)
}

export function currentTimer(): StageTimer | undefined {
  return store.getStore()
}

export function timed<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const timer = store.getStore()
  return timer ? timer.time(name, fn) : fn()
}
