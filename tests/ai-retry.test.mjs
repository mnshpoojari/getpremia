import test from 'node:test'
import assert from 'node:assert/strict'
import { retryAIRequest } from '../lib/thesis/aiRetry.js'

test('AI calls retry quota failures twice with exponential backoff, then succeed', async () => {
  const attempts = []
  const delays = []
  const result = await retryAIRequest(async attempt => {
    attempts.push(attempt)
    if (attempt < 2) throw new Error('429 Too Many Requests')
    return 'ok'
  }, {
    maxRetries: 2,
    baseDelayMs: 250,
    isRetryable: error => /429/.test(error.message),
    wait: async ms => { delays.push(ms) },
  })

  assert.equal(result, 'ok')
  assert.deepEqual(attempts, [0, 1, 2])
  assert.deepEqual(delays, [250, 500])
})

test('AI retry stops after two retries and does not retry non-retryable errors', async () => {
  let attempts = 0
  const wait = async () => {}
  await assert.rejects(retryAIRequest(async () => {
    attempts++
    throw new Error('429 rate limit')
  }, { maxRetries: 2, isRetryable: () => true, wait }), /429/)
  assert.equal(attempts, 3)

  attempts = 0
  await assert.rejects(retryAIRequest(async () => {
    attempts++
    throw new Error('400 invalid request')
  }, { maxRetries: 2, isRetryable: error => /429/.test(error.message), wait }), /400/)
  assert.equal(attempts, 1)
})
