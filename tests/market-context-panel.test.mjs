import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('market context benchmarks render sourced and explicit missing values without a skeleton', async () => {
  const panel = await readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8')
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  const marketQuery = await readFile(new URL('../lib/queries/marketContext.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(panel, /hasAnyMetric/)
  assert.match(panel, /data\.cagr\.value != null/)
  assert.match(panel, /data\.ev_ebitda\.value/)
  assert.match(panel, /no qualifying sourced figure found/)
  assert.match(panel, /PROJECTED MARKET SIZE/)
  assert.match(panel, /PROJECTED CAGR/)
  assert.match(panel, /EV \/ EBITDA/)
  assert.doesNotMatch(panel, /Skeleton/)
  assert.match(panel, /scope_match !== 'unverified'/)
  assert.match(panel, /date not stated/)
  assert.match(panel, /data\.searched\?\.reasons/)
  assert.match(panel, /EV \/ REVENUE/)
  assert.match(panel, /data\.key_insight && data\.key_insight_source\?\.url/)
  assert.match(marketQuery, /must be supported by one supplied snippet and end with that snippet's \[S#\] citation/)
  assert.match(page, /data\.classification\.lowDataMode && market && \([\s\S]*?<MarketContextPanel/)
  assert.match(page, /data && !data\.classification\.lowDataMode && market && \([\s\S]*?<MarketContextPanel/)
  assert.match(page, /benchmarkQuery = analysis\.query\.raw_query \|\| analysis\.query\.sector/)
  assert.match(page, /&q=\$\{encodeURIComponent\(benchmarkQuery\)\}/)
  const benchmarkRoute = await readFile(new URL('../app/api/benchmarks/route.ts', import.meta.url), 'utf8')
  assert.match(benchmarkRoute, /getMarketContext\(sector, geography, query \|\| sector\)/)
})
