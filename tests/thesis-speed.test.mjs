import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSynthesisPrompt, BRIEFING_LABELS } from '../lib/thesis/synthesisPrompt.ts'
import { runThesisPipeline } from '../lib/thesis/orchestrate.js'

const entries = [
  { id: 'E1', type: 'deal_fact', text: 'Northgate bought Alder Pay for $48 million', source: 'Reuters', url: 'https://example.com/1', date: '2025-03-01' },
  { id: 'E2', type: 'research_regulation', text: 'The regulator requires a licence', source: 'Gov', url: 'https://example.com/regulation', date: '2026-01-01' },
]
const draft = `**Market snapshot.** The regulator requires a licence before a change of control [E2]. Financial services providers meet local customer needs.

**Who is active.** Local institutions serve consumers and businesses through digital channels.

**Valuation and economics.** Revenue depends on customer adoption, pricing, and service costs.

**What the deal tape says.** Tracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months. The 90-day directional threshold is 2 deals. The sample is too small to establish a trend.

**So what.** Verify local operators, transaction terms, and comparable-company economics before drawing a market-wide conclusion.

Basis: 2 tracked deals in the 12-month window plus supplied sources.`
const params = {
  userInput: 'Payments in the UK', rawQuery: 'payments', sector: 'Financial Services', geography: 'United Kingdom', consensusState: 'QUIET',
  count30d: 0, count90d: 1, count365d: 2, mediaCount90d: 3, sourceCount: 2, signalTier: 'insufficient',
  confidencePercent: 10, activeMonths: 1, synthesisItems: [], marketContext: null, expansionDescription: null,
  analysisContext: {
    classification: { direction: 'Early signal (limited data)', strength: 'Low', scope: 'core-12m', rule: 'early-signal-core-12m', scopeLabel: 'core deals over 12 months' },
    counts: { core30d: 0, core90d: 1, core12m: 2 }, rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
  },
}
const run = (call, over = {}) => runThesisPipeline({ params, entries, writerModel: 'strong', retryWriterModel: 'fast', criticModel: 'critic', call, isQuota: err => /429|quota/i.test(String(err?.message ?? err)), criticEnabled: false, ...over })

test('writer call receives a timeout no larger than the remaining deadline', async () => {
  let seen
  await run(async (_model, _prompt, opts) => { seen = opts; return draft }, { deadlineMs: 9000, now: () => 1000, startedAt: 0 })
  assert.equal(seen.timeoutMs, 8000)
  assert.equal(seen.maxOutputTokens, 2400)
})

test('thin-data prompt reflects Analysis classification and requires five sections', () => {
  const prompt = buildSynthesisPrompt({ ...params, analysisClassification: params.analysisContext.classification.direction, synthesisItems: [], backgroundSources: [], analysisCounts: params.analysisContext.counts, analysisRules: params.analysisContext.rules })
  for (const label of BRIEFING_LABELS) assert.ok(prompt.includes(`**${label}.**`))
  assert.match(prompt, /Early signal \(limited data\)/)
  assert.doesNotMatch(prompt, /Signal tier: insufficient/)
  assert.match(prompt, /too small to establish a trend/)
})

test('critic disabled: clean five-section draft needs one writer call', async () => {
  const calls = []
  const result = await run(async model => { calls.push(model); return draft })
  assert.deepEqual(calls, ['strong'])
  assert.equal(result.meta.fallback, false)
  assert.equal(result.meta.model_calls, 1)
  assert.equal(result.meta.retry_ran, false)
  for (const label of BRIEFING_LABELS) assert.ok(result.thesis.includes(`## ${label}`))
})

test('a hard validation failure retries on the faster writer model', async () => {
  const calls = []
  const invalid = draft.replace('[E2]', '[E9]')
  const result = await run(async model => { calls.push(model); return calls.length === 1 ? invalid : draft })
  assert.deepEqual(calls, ['strong', 'fast'])
  assert.equal(result.meta.retry_ran, true)
  assert.equal(result.meta.fallback, false)
  assert.doesNotMatch(result.thesis, /E9/)
})
