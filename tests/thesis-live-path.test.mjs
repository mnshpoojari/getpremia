import test from 'node:test'
import assert from 'node:assert/strict'
import { runThesisPipeline } from '../lib/thesis/orchestrate.js'

test('stubbed Gemini writer runs the complete thesis validator and renders benchmark, thin counts, and recency repair', async () => {
  const stubbedGeminiResponse = `## The sector

The market size is USD 18 billion in India in 2026 [E2]. Transactions can include acquisitions, minority investments, and strategic partnerships. Prior reports described procurement arrangements across this sector [E1].

## What the data says

Tracked sources show 1 deal in the last 90 days and 2 deals in the last 12 months for Defence & Aerospace in India (classification scope: core-12m). The sample is too small to establish a trend.`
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
  assert.match(response.thesis, /Earlier context \(2025\): Prior reports described procurement arrangements across this sector \[2\]/)
  assert.match(response.thesis, /Transactions can include acquisitions, minority investments, and strategic partnerships\./)
  assert.match(response.thesis, /1 deal in the last 90 days and 2 deals in the last 12 months/)
  assert.doesNotMatch(response.thesis, /emerging trend|momentum|consolidation/i)
})

test('unknown-sector fallback requests a small Gemini overview and rejects unsafe prose', async () => {
  const calls = []
  const responses = [
    '## The sector\n\n## What the data says',
    'This sector supplies specialist materials to industrial customers. Transactions can involve producers, distributors, and technical service providers.',
  ]
  const params = {
    sector: 'Specialty Materials', geography: 'Kenya', signalTier: 'insufficient', count90d: 0, count365d: 0,
    analysisContext: { classification: { direction: 'Insufficient Data', scope: 'core-90d' }, counts: { core90d: 0, core12m: 0 }, rules: {} },
  }
  const result = await runThesisPipeline({
    params, entries: [], writerModel: 'stubbed-gemini', criticModel: 'unused',
    call: async (_model, prompt) => { calls.push(prompt); return responses.shift() },
    isQuota: () => false, criticEnabled: false,
  })
  assert.equal(calls.length, 2)
  assert.match(calls[1], /Do not include any numbers, dates, named companies, named organizations, or proper nouns/)
  assert.match(result.thesis, /This sector supplies specialist materials/)
})
