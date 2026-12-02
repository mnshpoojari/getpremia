import test from 'node:test'
import assert from 'node:assert/strict'
import { buildWriterPrompt, runThesisPipeline } from '../lib/thesis/orchestrate.js'

const entries = [
  { id: 'E1', type: 'deal_fact', text: 'Northgate bought Alder Pay for $48 million', source: 'Reuters', url: 'https://example.com/1', date: '2025-03-01' },
  { id: 'E2', type: 'research_regulation', text: 'The regulator requires a licence', source: 'Gov', url: null, date: null },
]

const draft = `## The sector

The regulator requires a licence before a change of control [E2]. Financial services includes providers that meet local customer needs. A made up claim [E9].

## What the data says

Tracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months for Financial Services in United Kingdom (classification scope: core-12m). There are too few tracked deals to establish a trend; more independently sourced deals would change the assessment. A made up claim [E9].`

const params = {
  userInput: 'Payments in the UK', sector: 'Financial Services', geography: 'United Kingdom', consensusState: 'QUIET',
  count30d: 0, count90d: 1, count365d: 2, mediaCount90d: 3, sourceCount: 2, signalTier: 'sufficient',
  confidencePercent: 10, activeMonths: 1, synthesisItems: [], marketContext: null, expansionDescription: null,
  analysisContext: {
    classification: { direction: 'Early signal (limited data)', strength: 'Low', scope: 'core-12m', rule: 'early-signal-core-12m', scopeLabel: 'core deals over 12 months' },
    counts: { core90d: 1, core12m: 2 },
    rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
  },
}

const isQuota = err => /429|quota/i.test(String(err?.message ?? err))
const run = (call, over = {}) => runThesisPipeline({ params, entries, writerModel: 'w', criticModel: 'c', call, isQuota, ...over })

test('critic disabled: one model call, no retry, hard violations still cleaned', async () => {
  const calls = []
  const call = async (model) => { calls.push(model); return draft }
  const r = await run(call, { criticEnabled: false })
  assert.deepEqual(calls, ['w'])
  assert.equal(r.meta.model_calls, 1)
  assert.equal(r.meta.retry_ran, false)
  assert.ok(!r.thesis.includes('made up claim'))
  assert.ok(typeof r.meta.writer_ms === 'number')
})

test('critic disabled still retries one hard validator violation before falling back', async () => {
  const invalid = draft.replaceAll('[E9]', '[E1]').replace('The regulator requires a licence before a change of control [E2].', 'The regulator requires a licence before a change of control [E9].')
  const corrected = invalid.replace('[E9]', '[E2]')
  const calls = []
  const call = async model => { calls.push(model); return calls.length === 1 ? invalid : corrected }
  const r = await run(call, { criticEnabled: false })
  assert.deepEqual(calls, ['w', 'w'])
  assert.equal(r.meta.retry_ran, true)
  assert.equal(r.meta.fallback, false)
  assert.ok(!r.thesis.includes('E9'))
})

test('early signal prompt prints the Analysis classification instead of the insufficient signal tier', () => {
  const prompt = buildWriterPrompt({
    ...params,
    signalTier: 'insufficient',
    analysisContext: {
      classification: { direction: 'Early signal (limited data)', strength: 'Low', scope: 'core-12m', rule: 'early-signal-core-12m', scopeLabel: '12-month core deals' },
      counts: { core90d: 1, core12m: 2 },
      rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
    },
  }, entries, '2026-11-29')
  assert.match(prompt, /Analysis classification: Early signal \(limited data\)/)
  assert.doesNotMatch(prompt, /Signal tier: insufficient/)
})

test('writer prompt keeps an obscure requested niche central despite its broad category label', () => {
  const prompt = buildWriterPrompt({ ...params, searchTopic: 'Dog Food' }, entries, '2026-11-29')
  assert.match(prompt, /requested focus is "Dog Food"/)
  assert.match(prompt, /the broader taxonomy label is only a grouping aid/)
  assert.match(prompt, /Requested focus: Dog Food/)
})

test('writer call receives a timeout no larger than the remaining deadline', async () => {
  let seen
  const call = async (model, prompt, opts) => { seen = opts.timeoutMs; return draft }
  await run(call, { criticEnabled: false, deadlineMs: 9000, now: () => 1000, startedAt: 0 })
  assert.equal(seen, 8000)
})

test('deadline already used up returns deterministic analysis without calling the model', async () => {
  let called = false
  const call = async () => { called = true; return draft }
  const r = await run(call, { criticEnabled: false, deadlineMs: 9000, now: () => 9500, startedAt: 0 })
  assert.equal(called, false)
  assert.equal(r.meta.fallback, true)
  assert.equal(r.meta.fallback_reason, 'deadline')
  assert.match(r.thesis, /^## The sector/)
  assert.match(r.thesis, /## What the data says/)
  assert.match(r.thesis, /Generated without AI synthesis \(provider unavailable\)\./)
})

test('a writer timeout is reported as a deadline fallback, not a quota error', async () => {
  const call = async () => { throw new Error('model call timed out after 8000ms') }
  const r = await run(call, { criticEnabled: false })
  assert.equal(r.meta.fallback_reason, 'deadline')
  assert.equal(r.meta.quota_error, false)
})
