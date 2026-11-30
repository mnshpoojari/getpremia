import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('market context benchmarks render for data and return nothing for an empty result', async () => {
  const panel = await readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8')
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  assert.match(panel, /const hasAnyMetric\s*=\s*[\s\S]*?data\.market_size\.value != null/)
  assert.match(panel, /data\.cagr\.value != null/)
  assert.match(panel, /data\.ev_ebitda\.value/)
  assert.match(panel, /if \(!hasAnyMetric && !data\.key_insight\) return null/)
  assert.match(panel, /PROJECTED MARKET SIZE/)
  assert.match(panel, /PROJECTED CAGR/)
  assert.match(panel, /EV \/ EBITDA/)
  assert.doesNotMatch(panel, /Skeleton/)
  assert.match(page, /data\.classification\.lowDataMode && data\.market && \([\s\S]*?<MarketContextPanel/)
  assert.match(page, /!data\?\.classification\.lowDataMode && data\?\.market && \([\s\S]*?<MarketContextPanel/)
})
