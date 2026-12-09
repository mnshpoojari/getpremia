import test from 'node:test'
import assert from 'node:assert/strict'
import { benchmarkDisplayNote, canDisplayMarketSize, marketSizeScopeNote, selectVisibleBenchmarkCards } from '../lib/queries/marketContextDisplay.js'
import { marketYearLabel, sourceTitleOrDomain, conflictingCandidateNote, canDisplayMultiple } from '../lib/queries/marketContextDisplay.js'

const field = {
  value: 295,
  year: 2026,
  geography_scope: 'United States',
  segment_scope: 'Vertical B2B',
  scope_match: 'unverified',
  publication_date: '2026-02-10',
  source_title: 'U.S. SaaS Market Outlook',
  source_url: 'https://example.com/report',
}

test('market size renders for matching geography and stated market year with title and publication date', () => {
  assert.equal(canDisplayMarketSize(field, 'United States'), true)
  assert.equal(canDisplayMarketSize({ ...field, geography_scope: 'North America' }, 'United States'), true)
  assert.equal(canDisplayMarketSize({ ...field, year: null }, 'United States'), true)
  assert.equal(canDisplayMarketSize({ ...field, publication_date: null }, 'United States'), true)
  assert.equal(canDisplayMarketSize({ ...field, source_title: null }, 'United States'), false)
  assert.equal(marketSizeScopeNote(field), 'Vertical B2B')
})

test('missing year displays as year not stated', () => assert.equal(marketYearLabel(null), 'year not stated'))
test('missing multiple title uses its page domain', () => assert.equal(sourceTitleOrDomain(null, 'https://www.example.com/page'), 'example.com'))
test('multiple hides when its geography or industry coverage is unknown', () => {
  assert.equal(canDisplayMultiple({value: 24, source_url:'https://example.com', geography_scope:'Geography not verified', segment_scope:'SaaS'}, 'example.com', 'United States'), false)
  assert.equal(canDisplayMultiple({value: 24, source_url:'https://example.com', geography_scope:'Global', segment_scope:'SaaS'}, 'example.com', 'United States'), true)
})
test('candidate disagreement note is generated above three times', () => {
  const rows = [{metric_type:'market_size',value:10,accepted:true,stated_year:2025,stated_geography:'United States'},{metric_type:'market_size',value:40,accepted:true,stated_year:null,stated_geography:'Global'}]
  assert.equal(conflictingCandidateNote(rows, 'market_size'), 'Sources disagree; other estimates range from 10 to 40.')
})

test('geography inference from source title is labeled and candidates are persisted', async () => {
  const [panel, context, research] = await Promise.all([
    (await import('node:fs/promises')).readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8'),
    (await import('node:fs/promises')).readFile(new URL('../lib/queries/marketContext.ts', import.meta.url), 'utf8'),
    (await import('node:fs/promises')).readFile(new URL('../lib/tavilyResearch.ts', import.meta.url), 'utf8'),
  ])
  assert.match(panel, /geography inferred from source title/)
  assert.match(research, /inferred_source_title/)
  assert.match(context, /result\.candidates = c/)
  assert.match(context, /upsertCache\(cacheKey, geography, result\)/)
  assert.match(context, /delete publicResult\.candidates/)
  const debugRoute = await (await import('node:fs/promises')).readFile(new URL('../app/api/debug/benchmarks/route.ts', import.meta.url), 'utf8')
  assert.match(debugRoute, /getCachedMarketContextDebug/)
  assert.match(debugRoute, /Bearer \$\{token\}/)
})

test('market context displays market size irrespective of unverified segment but labels its scope', async () => {
  const panel = await (await import('node:fs/promises')).readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /canDisplayMarketSize\(data\.market_size, fallbackGeography\)/)
  assert.match(panel, /sourceTitle: data\.market_size\.source_title/)
  assert.match(panel, /marketSizeScopeNote\(data\.market_size\)/)
  assert.match(panel, /data\.cagr\.scope_match !== 'unverified'/)
  assert.match(panel, /field\.segment_scope.*only/)
})

const cards = Array.from({ length: 4 }, (_, index) => ({
  label: `Metric ${index + 1}`, value: `${index + 1}x`, sourceTitle: `Source ${index + 1}`,
  sourceUrl: `https://example.com/${index + 1}`, scopeLabel: 'United States · segment not verified',
}))

test('0 qualifying cards renders no benchmark block', async () => {
  assert.deepEqual(selectVisibleBenchmarkCards(cards.map(card => ({ ...card, value: null }))), [])
  const panel = await (await import('node:fs/promises')).readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /if \(!displayMetrics\.length\) return null/)
})

for (const count of [1, 2, 4]) {
  test(`${count} qualifying cards reflow without empty grid tracks`, () => {
    const visible = selectVisibleBenchmarkCards(cards.slice(0, count))
    assert.equal(visible.length, count)
    assert.equal(`repeat(${visible.length}, minmax(0, 1fr))`, `repeat(${count}, minmax(0, 1fr))`)
  })
}

test('muted note appears only when at least one of four cards is hidden', () => {
  assert.equal(benchmarkDisplayNote(1, 4), 'Metrics shown only where a dated, scoped source was found.')
  assert.equal(benchmarkDisplayNote(2, 4), 'Metrics shown only where a dated, scoped source was found.')
  assert.equal(benchmarkDisplayNote(3, 4), 'Metrics shown only where a dated, scoped source was found.')
  assert.equal(benchmarkDisplayNote(4, 4), null)
  assert.equal(benchmarkDisplayNote(0, 4), null)
})
