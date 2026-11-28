import test from 'node:test'
import assert from 'node:assert/strict'
import {
  ANALYSIS_RULES,
  classifyAnalysis,
  getWideningTierCounts,
  parseAnalysisQuery,
  pluralize,
  relevanceScore,
  tagDealScope,
  validateAnalysis,
} from '../lib/analysis/core.js'

test('query parsing keeps recognized sector and geography across broad and narrow queries', () => {
  const cases = [
    ['AI in United Arab Emirates', 'AI & Data Infrastructure', 'United Arab Emirates'],
    ['fintech in India', 'Fintech', 'India'],
    ['climate tech in Singapore', 'Climate Infrastructure', 'Singapore'],
    ['logistics in Southeast Asia', 'Logistics & Supply Chain', 'Southeast Asia'],
    ['defence and aerospace in India', 'Defence & Aerospace', 'India'],
    ['renewable energy in Brazil', 'Energy', 'Brazil'],
    ['healthcare IT in United States', 'Healthcare IT', 'United States'],
    ['education technology in Kenya', 'Education Tech', 'Kenya'],
    ['robotics in Germany', 'Robotics', 'Germany'],
    ['agriculture technology in Nigeria', 'Agriculture Tech', 'Nigeria'],
    ['semiconductors in Taiwan', 'Semiconductors', 'Taiwan'],
    ['real estate in UK', 'Real Estate', 'United Kingdom'],
  ]
  for (const [query, sector, geography] of cases) {
    const parsed = parseAnalysisQuery(query)
    assert.equal(parsed.sector, sector, query)
    assert.equal(parsed.geography, geography, query)
    assert.ok(parsed.provided_terms.length > 0, query)
  }
})

test('sector-only and geography-only queries retain scope and supplied terms', () => {
  const sectorOnly = parseAnalysisQuery('fintech')
  assert.equal(sectorOnly.scope, 'sector-only')
  assert.equal(sectorOnly.sector, 'Fintech')
  const geographyOnly = parseAnalysisQuery('in Japan')
  assert.equal(geographyOnly.scope, 'geography-only')
  assert.equal(geographyOnly.geography, 'Japan')
  const unrecognized = parseAnalysisQuery('AI sovereign compute in UAE')
  assert.deepEqual(unrecognized.provided_terms, ['AI', 'sovereign', 'compute', 'in', 'UAE'])
})

test('relevance gate rejects unrelated sources and accepts sources matching both dimensions', () => {
  assert.equal(relevanceScore('UAE security posture and Hormuz tensions', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, false)
  assert.equal(relevanceScore('Body mass index study in the United Arab Emirates', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, false)
  assert.equal(relevanceScore('UAE national artificial intelligence programme expands', '', 'AI & Data Infrastructure', 'United Arab Emirates').accepted, true)
  assert.equal(relevanceScore('AI infrastructure funding in Singapore', '', 'AI & Data Infrastructure', 'Singapore').accepted, true)
})

test('deal scope uses target company geography and sector, not investor location', () => {
  const outbound = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United States', targetSector: 'artificial intelligence',
    targetGeography: 'India', investorGeography: 'United States',
  })
  assert.equal(outbound.is_core, false)
  assert.equal(outbound.is_outbound, false)
  const explicitlyOutbound = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United States', targetSector: 'AI software',
    targetGeography: 'India', investorGeography: 'United States', outbound: true,
  })
  assert.equal(explicitlyOutbound.is_core, true)
  assert.equal(explicitlyOutbound.is_outbound, true)
  const adjacent = tagDealScope({
    sector: 'AI & Data Infrastructure', geography: 'United Arab Emirates', targetSector: 'robotics',
    targetGeography: 'UAE', sectorMatchHint: false,
  })
  assert.equal(adjacent.is_adjacent, true)
  assert.equal(adjacent.is_core, false)
})

test('tier counts keep widened evidence separate from core counts', () => {
  assert.deepEqual(getWideningTierCounts({ core90d: 1, core180d: 2, core12m: 4, widenedSector12m: 3, regionalDeals12m: 2, regional12m: 5, adjacent12m: 2 }), {
    core90d: 1, core180d: 2, core12m: 4, widenedSector12m: 3, regionalDeals12m: 2, regional12m: 5, adjacent12m: 2,
  })
})

test('classification is deterministic across 90-day, historical and widened tiers', () => {
  assert.deepEqual(classifyAnalysis({ core90d: 0, core180d: 0, core12m: 0 }), {
    direction: 'Insufficient Data', strength: 'Low', scope: 'insufficient', widenedCount: 0, rule: 'no-relevant-items-after-widening',
  })
  assert.equal(classifyAnalysis({ core90d: 0, core12m: 1 }).direction, 'Early signal (limited data)')
  assert.equal(classifyAnalysis({ core90d: 0, widenedSector12m: 2 }).scope, 'widened-sector-12m')
  assert.equal(classifyAnalysis({ core90d: 0, regional12m: 1 }).scope, 'regional-12m')
  assert.equal(classifyAnalysis({ core90d: 0, regional12m: 1 }).direction, 'Insufficient Data')
  assert.equal(classifyAnalysis({ core90d: 0, regionalDeals12m: 1 }).scope, 'regional-deals-12m')
  assert.equal(classifyAnalysis({ core90d: 0, adjacent12m: 1 }).scope, 'adjacent-12m')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 1, coreSources: 2 }).direction, 'Accelerating')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 2, coreSources: 2 }).direction, 'Steady')
  assert.equal(classifyAnalysis({ core90d: 2, corePrior90d: 3, coreSources: 2 }).direction, 'Cooling')
  assert.equal(ANALYSIS_RULES.MIN_CORE_DEALS_FOR_DIRECTIONAL, 2)
})

test('validator catches count drift, duplicate claims, missing citations and unrelated context', () => {
  const evidence = { core90d: 1, core180d: 1, core12m: 1, corePrior90d: 0, coreSources: 1 }
  const classification = classifyAnalysis(evidence)
  const base = {
    query: { sector: 'AI & Data Infrastructure', geography: 'United Arab Emirates' },
    evidence, counts: { core90d: 1 }, classification, rules: ANALYSIS_RULES,
    context: { primer: [], sources: [], items: [] },
  }
  assert.equal(validateAnalysis(base).valid, true)
  const bad = {
    ...base,
    counts: { core90d: 2 },
    context: {
      sources: [{ id: 1, source: 'Example', date: '2026-01-01', url: 'https://example.com' }],
      primer: [{ claims: [
        { text: 'UAE AI investments grew.', sourceIds: [1] },
        { text: 'UAE AI investments grew.', sourceIds: [1] },
        { text: 'An uncited claim.', sourceIds: [] },
      ] }],
      items: [{ title: 'Nuclear power in the UAE', source: 'Example', date: '2026-01-01', url: 'https://example.com/nuclear', tier: 'Regional context' }],
    },
  }
  const result = validateAnalysis(bad)
  assert.equal(result.valid, false)
  assert.ok(result.failures.some(failure => failure.includes('count')))
  assert.ok(result.failures.some(failure => failure.includes('duplicate')))
  assert.ok(result.failures.some(failure => failure.includes('citation')))
  assert.ok(result.failures.some(failure => failure.includes('unrelated')))
})

test('shared pluralization handles singular and plural count labels', () => {
  assert.equal(pluralize(1, 'tracked deal'), '1 tracked deal')
  assert.equal(pluralize(2, 'tracked deal'), '2 tracked deals')
  assert.equal(pluralize(1, 'transaction', 'transactions'), '1 transaction')
})
