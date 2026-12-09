import test from 'node:test'
import assert from 'node:assert/strict'
import { canDisplayMarketSize, marketSizeScopeNote } from '../lib/queries/marketContextDisplay.js'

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
  assert.equal(canDisplayMarketSize({ ...field, geography_scope: 'North America' }, 'United States'), false)
  assert.equal(canDisplayMarketSize({ ...field, year: null }, 'United States'), false)
  assert.equal(canDisplayMarketSize({ ...field, publication_date: null }, 'United States'), false)
  assert.equal(canDisplayMarketSize({ ...field, source_title: null }, 'United States'), false)
  assert.match(marketSizeScopeNote(field), /^Segment scope not verified/)
})

test('market context displays market size irrespective of unverified segment but labels its scope', async () => {
  const panel = await (await import('node:fs/promises')).readFile(new URL('../components/MarketContextPanel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /canDisplayMarketSize\(data\.market_size, fallbackGeography\)/)
  assert.match(panel, /sourceTitle: data\.market_size\.source_title/)
  assert.match(panel, /marketSizeScopeNote\(data\.market_size\)/)
  assert.match(panel, /data\.cagr\.scope_match !== 'unverified'/)
  assert.match(panel, /field\.segment_scope.*only; not the whole market/)
})
