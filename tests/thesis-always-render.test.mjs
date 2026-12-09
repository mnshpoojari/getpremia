import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { buildDeterministicSectorAnalysis } from '../lib/thesis/deterministic.js'
import { postThesisInputs } from '../lib/thesis/client.js'

const fixtures = [
  {
    name: 'strong', direction: 'Directional', scope: 'core-90d', core90d: 3, core12m: 8,
    expectedThin: false,
  },
  {
    name: 'early signal', direction: 'Early signal (limited data)', scope: 'core-12m', core90d: 1, core12m: 3,
    expectedThin: true,
  },
  {
    name: 'insufficient with no deals or cited sources', direction: 'Insufficient Data', scope: 'core-90d', core90d: 0, core12m: 0,
    expectedThin: true,
  },
]

for (const fixture of fixtures) {
  test(`${fixture.name}: always calls thesis and renders both count-consistent sections`, async () => {
    const params = {
      sector: 'Fintech', geography: 'United States', count90d: fixture.core90d, count365d: fixture.core12m,
      signalTier: fixture.expectedThin ? 'insufficient' : 'strong',
      analysisContext: {
        classification: { direction: fixture.direction, scope: fixture.scope },
        counts: { core90d: fixture.core90d, core12m: fixture.core12m },
        rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
      },
    }
    let calls = 0
    const response = await postThesisInputs(params, async (url, init) => {
      calls++
      assert.equal(url, '/api/thesis')
      assert.equal(init.method, 'POST')
      return new Response(JSON.stringify(buildDeterministicSectorAnalysis(params)), { status: 200 })
    })
    const body = await response.json()
    const rendered = body.thesis
    assert.equal(calls, 1)
    assert.match(rendered, /^## The sector/m)
    assert.match(rendered, /^## What the data says/m)
    assert.match(rendered, new RegExp(`${fixture.core90d} deal${fixture.core90d === 1 ? '' : 's'} in the last 90 days`))
    assert.match(rendered, new RegExp(`${fixture.core12m} deal${fixture.core12m === 1 ? '' : 's'} in the last 12 months`))
    assert.doesNotMatch(rendered, /^- /m)
    assert.equal(/(?:shows|proves|signals) (?:a )?(?:trend|momentum|acceleration)|market stage is/i.test(rendered), false)
    if (fixture.expectedThin) assert.match(rendered, /sample is too small to establish a trend/i)
  })
}

test('page always invokes thesis after successful analysis; no classification gate remains on the thesis path', async () => {
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  const route = await readFile(new URL('../app/api/analyse/route.ts', import.meta.url), 'utf8')
  const thesisRoute = await readFile(new URL('../app/api/thesis/route.ts', import.meta.url), 'utf8')
  assert.match(page, /void loadThesis\(analysis\.narrative\.fullAnalysisInputs\)/)
  assert.match(route, /fullAnalysisInputs:\s*thesisParams/)
  assert.doesNotMatch(page, /if\s*\([^)]*(?:lowDataMode|classification|MIN_CITED_BACKGROUND_SOURCES_FOR_THESIS)[^)]*\)\s*\{?\s*void loadThesis/)
  assert.doesNotMatch(route, /skipThesis|MIN_CITED_BACKGROUND_SOURCES_FOR_THESIS|thesisSynthesisPresentation/)
  assert.match(page, /const THESIS_REQUEST_TIMEOUT_MS = 55_000/)
  assert.match(thesisRoute, /export const maxDuration = 60/)
})

test('results with insufficient data can still be pinned to the Pad', async () => {
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  const pinButton = page.match(/<button\s+className="results-pin-button"[\s\S]*?<\/button>/)?.[0]
  assert.ok(pinButton, 'results page has a Pin to Pad control')
  assert.match(pinButton, /onClick=\{handlePin\}/)
  assert.match(pinButton, /Pin to Pad/)
  assert.doesNotMatch(pinButton, /disabled=/)
  assert.match(page, /data\.classification\.direction === 'Insufficient Data' \? 'INSUFFICIENT DATA'/)
})

test('deterministic fallback uses plain scope language and lists up to five tracked deals by date', () => {
  const params = {
    sector: 'Defence & Aerospace', geography: 'India', count90d: 1, count365d: 2,
    signalTier: 'insufficient',
    analysisContext: {
      classification: { direction: 'Early signal (limited data)', scope: 'core-12m' },
      counts: { core90d: 1, core12m: 2 }, rules: { MIN_CORE_DEALS_FOR_DIRECTIONAL: 2 },
    },
    synthesisItems: [
      { title: 'Older deal', source: 'Publisher A', published_date: '2025-01-10' },
      { title: 'Newest deal', source: 'Publisher B', published_date: '2026-02-03' },
      { title: 'Middle deal', source: 'Publisher C', published_date: '2025-12-01' },
      { title: 'No date deal', source: 'Publisher D' },
      { title: 'Fourth deal', source: 'Publisher E', published_date: '2025-06-01' },
      { title: 'Fifth deal', source: 'Publisher F', published_date: '2025-03-01' },
      { title: 'Sixth deal', source: 'Publisher G', published_date: '2025-02-01' },
    ],
  }
  const rendered = buildDeterministicSectorAnalysis(params).thesis
  assert.match(rendered, /classification is based on the 12-month window/)
  assert.doesNotMatch(rendered, /core-12m|classification scope/i)
  assert.ok(rendered.indexOf('- Newest deal — Publisher B — 2026-02-03') < rendered.indexOf('- Middle deal — Publisher C — 2025-12-01'))
  assert.equal((rendered.match(/^- /gm) ?? []).length, 5)
  assert.doesNotMatch(rendered, /Older deal/)
})
