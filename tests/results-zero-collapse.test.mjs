import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('zero-deal results collapse the header, chart/tape/evidence empties, and threshold bars', async () => {
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  assert.ok(page.includes("noTrackedDeals ? 'No qualifying tracked deals in this window'"))
  assert.doesNotMatch(page, /chart, deal tape, and recent transactions &amp; mentions are unavailable/)
  assert.ok(page.includes('{data && !noTrackedDeals ? ('))
  assert.match(page, /<details className="results-card" aria-label="What would change this call"/)
  assert.match(page, /!noTrackedDeals && sectionStates\.dealTape === 'insufficient'/)
})

test('(est.) definition only appears when the analysis contains its marker', async () => {
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  assert.ok(page.includes("data.narrative.fullAnalysis.includes('(est.)') && <p"))
  const loadingStart = page.indexOf('{analysis.length === 0 && thesisLoading')
  const loadedStart = page.indexOf('{analysis.length > 0 && (', loadingStart)
  assert.ok(loadingStart >= 0 && loadedStart > loadingStart)
  assert.doesNotMatch(page.slice(loadingStart, loadedStart), /marks an approximate numeric estimate/)
})
