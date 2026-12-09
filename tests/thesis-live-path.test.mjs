import test from 'node:test'
import assert from 'node:assert/strict'
import { runThesisPipeline } from '../lib/thesis/orchestrate.js'

test('stubbed Gemini writer runs the complete thesis validator and renders benchmark, thin counts, and recency repair', async () => {
  const stubbedGeminiResponse = `**Market snapshot.** The market size is USD 18 billion in India in 2026 [E2]. Transactions can include acquisitions, minority investments, and strategic partnerships. Earlier procurement was described in 2025 [E1].

**Who is active.** Public institutions and private contractors participate in procurement and specialist supply.

**Valuation and economics.** Contract visibility, technical differentiation, and production capacity influence economics.

**What the deal tape says.** Tracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months. The 90-day directional threshold is 2 deals. The sample is too small to establish a trend.

**So what.** Verify contract pipelines, production capacity, and disclosed comparable transactions before drawing a market-wide conclusion.

Basis: 2 tracked deals in the 12-month window plus supplied sources.`
  const entries = [
    { id: 'E1', type: 'research_structure', text: 'Procurement overview: Reports describe common procurement arrangements.', source: 'Sector Journal', url: 'https://example.org/procurement', date: '2025-06-01' },
    { id: 'E2', type: 'benchmark', text: 'Market size: USD 18bn in 2026 (scope: India).', source: 'Market Ledger', url: 'https://example.org/market', date: '2026-01-15' },
  ]
  const params = {
    userInput: 'Defence & Aerospace in India', sector: 'Defence & Aerospace', geography: 'India', signalTier: 'insufficient',
    count90d: 1, count365d: 2,
    analysisContext: {
      classification: { direction: 'Early signal (limited data)', scope: 'core-12m' },
      counts: { core90d: 1, core12m: 2 }, rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
    },
  }
  const response = await runThesisPipeline({
    params, entries, writerModel: 'stubbed-gemini', criticModel: 'unused',
    call: async () => stubbedGeminiResponse, isQuota: () => false, criticEnabled: false,
  })
  assert.equal(response.meta.fallback, false)
  assert.match(response.thesis, /market size is USD 18 billion in India in 2026 \[1\]/i)
  assert.match(response.thesis, /Earlier context \(2025\): Earlier procurement was described in 2025 \[2\]/)
  assert.match(response.thesis, /Transactions can include acquisitions, minority investments, and strategic partnerships\./)
  assert.match(response.thesis, /1 deal in the last 90 days and 2 deals in the last 12 months/)
  assert.doesNotMatch(response.thesis, /emerging trend|momentum|consolidation/i)
})

test('writer retry failure renders deterministic sections, count-safe checklist and a research-unavailable notice', async () => {
  const calls = []
  const params = {
    sector: 'Specialty Materials', geography: 'Kenya', signalTier: 'insufficient', count90d: 0, count365d: 0,
    analysisContext: { classification: { direction: 'Insufficient Data', scope: 'core-90d' }, counts: { core90d: 0, core12m: 0 }, rules: {} },
  }
  const result = await runThesisPipeline({
    params, entries: [], writerModel: 'stubbed-gemini', retryWriterModel: 'stubbed-fast', criticModel: 'unused',
    call: async (model, prompt, options) => { calls.push({ model, prompt, options }); throw new Error('provider timeout') },
    isQuota: () => false, criticEnabled: false,
  })
  assert.equal(calls.length, 2) // writer and one fast-model retry
  assert.deepEqual(calls.map(call => call.model), ['stubbed-gemini', 'stubbed-fast'])
  assert.ok(calls.every(call => call.options.googleSearch === true))
  assert.match(result.thesis, /## Market snapshot\n+Live background research was unavailable for this request\. Retry to load sourced context\./)
  assert.match(result.thesis, /## Who is active\n+General context: Depending on the value chain, the ecosystem can include scaled operators/)
  assert.match(result.thesis, /Current named participants could not be established from the supplied sources\./)
  assert.match(result.thesis, /## Valuation and economics\n+General context: Economics are commonly assessed through revenue quality/)
  assert.match(result.thesis, /No sourced valuation multiples are available for this sector and geography\./)
  assert.match(result.thesis, /## What the deal tape says\n+0 deals in the last 90 days and 0 deals in the last 12 months were tracked for this query\./)
  assert.match(result.thesis, /## General diligence checklist \(not derived from tracked data\)\n+Assess revenue quality, customer retention, customer concentration, and contract terms/)
  assert.doesNotMatch(result.thesis, /Briefing unavailable, please retry\./)
})
