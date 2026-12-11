import test from 'node:test'
import assert from 'node:assert/strict'
import { StageTimer, runWithTimer } from '../lib/thesis/timing.ts'
import { MODELS } from '../lib/thesis/models.js'
import { callGeminiWithClient } from '../lib/thesis/geminiCall.js'

test('parse, maturity, relevance, and translation all use the configured lite model', () => {
  assert.equal(MODELS.parse, MODELS.maturity)
  assert.equal(MODELS.parse, MODELS.relevance)
  assert.equal(MODELS.parse, MODELS.translation)
})

test('mock Gemini SDK call logs purpose, status, latency, running count, grounding config and summary', async () => {
  const timer = new StageTimer()
  const output = []
  let modelOptions
  let receivedPrompt
  const client = {
    getGenerativeModel(options) {
      modelOptions = options
      return { async generateContent(prompt) {
        receivedPrompt = prompt
        return { response: { text: () => 'mock synthesis', usageMetadata: { thoughtsTokenCount: 0, candidatesTokenCount: 23 } } }
      } }
    },
  }
  const usage = {}
  const oldInfo = console.info
  const oldError = console.error
  console.info = (...values) => output.push(values.join(' '))
  console.error = (...values) => output.push(values.join(' '))
  try {
    const result = await runWithTimer(timer, () => callGeminiWithClient({
      client, model: MODELS.synthesis, prompt: 'empty-context prompt', generationConfig: { maxOutputTokens: 2400 },
      googleSearch: true, label: 'synthesis', timeoutMs: 1000, usage,
    }))
    timer.logGeminiSummary()
    assert.equal(result, 'mock synthesis')
  } finally {
    console.info = oldInfo
    console.error = oldError
  }
  assert.equal(receivedPrompt, 'empty-context prompt')
  assert.equal(modelOptions.model, MODELS.synthesis)
  assert.equal(modelOptions.generationConfig.maxOutputTokens, 2400)
  assert.ok(modelOptions.tools?.[0]?.googleSearchRetrieval)
  assert.deepEqual(usage, { thinkingTokens: 0, outputTokens: 23 })
  assert.ok(output.some(line => line.includes('[gemini-call]') && line.includes('"purpose":"synthesis"') && line.includes('"status":200') && line.includes('"count":1')))
  assert.ok(output.some(line => line === '[gemini-calls] total=1 by_purpose={"synthesis":1} errors=[]'))
})

test('mock Gemini SDK 429 logs the provider error with the running count', async () => {
  const timer = new StageTimer()
  const output = []
  const client = { getGenerativeModel: () => ({ generateContent: async () => { throw Object.assign(new Error('429 quota limit'), { status: 429 }) } }) }
  const oldInfo = console.info
  const oldError = console.error
  console.info = (...values) => output.push(values.join(' '))
  console.error = (...values) => output.push(values.join(' '))
  try {
    await assert.rejects(runWithTimer(timer, () => callGeminiWithClient({ client, model: 'mock-lite', prompt: 'relevance', generationConfig: {}, label: 'relevance', timeoutMs: 1000 })))
    timer.logGeminiSummary()
  } finally {
    console.info = oldInfo
    console.error = oldError
  }
  assert.ok(output.some(line => line.startsWith('[gemini-429]') && line.includes('"purpose":"relevance"') && line.includes('"status":429')))
  assert.ok(output.some(line => line.includes('[gemini-call]') && line.includes('"purpose":"relevance"') && line.includes('"count":1')))
  assert.ok(output.some(line => line === '[gemini-calls] total=1 by_purpose={"relevance":1} errors=[{"purpose":"relevance","status":429}]'))
})
