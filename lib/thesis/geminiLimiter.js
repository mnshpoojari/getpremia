export class GeminiSemaphore {
  constructor(limit = 3) {
    this.limit = limit
    this.active = 0
    this.queue = []
  }

  async withSlot(fn) {
    if (this.active >= this.limit) await new Promise(resolve => this.queue.push(resolve))
    this.active++
    try {
      return await fn()
    } finally {
      this.active--
      this.queue.shift()?.()
    }
  }
}
