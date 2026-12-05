import test from 'node:test'
import assert from 'node:assert/strict'
import { StageTimer } from '../lib/thesis/timing.ts'
import { MODELS } from '../lib/thesis/models.js'

test('parse, maturity, relevance, and translation all use the configured lite model', () => {
  assert.equal(MODELS.parse, MODELS.maturity)
  assert.equal(MODELS.parse, MODELS.relevance)
  assert.equal(MODELS.parse, MODELS.translation)
})

test('Gemini calls log purpose, status, latency, running count, explicit 429 and one-line summary', () => {
  const timer = new StageTimer()
  const output = []
  const oldInfo = console.info
  const oldError = console.error
  console.info = (...values) => output.push(values.join(' '))
  console.error = (...values) => output.push(values.join(' '))
  try {
    timer.recordGeminiCall('relevance', 429, 105)
    timer.recordGeminiCall('synthesis', 200, 240)
    timer.logGeminiSummary()
  } finally {
    console.info = oldInfo
    console.error = oldError
  }
  assert.ok(output.some(line => line.startsWith('[gemini-429]')))
  assert.ok(output.some(line => line.includes('"purpose":"relevance"') && line.includes('"status":429') && line.includes('"latency_ms":105') && line.includes('"count":1')))
  assert.ok(output.some(line => line.includes('[gemini-call]') && line.includes('"purpose":"synthesis"') && line.includes('"count":2')))
  assert.ok(output.some(line => line === '[gemini-calls] total=2 by_purpose={"relevance":1,"synthesis":1} errors=[{"purpose":"relevance","status":429}]'))
})
