import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('sector analysis uses the editorial dossier structure', async () => {
  const [page, css] = await Promise.all([
    readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/globals.css', import.meta.url), 'utf8'),
  ])

  assert.match(page, /results-page--dossier/)
  assert.match(page, /results-header-actions/)
  assert.match(page, /results-premia-read-integrated/)
  assert.match(page, /results-metrics--dossier/)
  assert.match(page, /results-market-section/)
  assert.match(page, /Sector benchmarks &amp; landscape/)
  assert.match(css, /\.results-page--dossier \.results-verdict/)
  assert.match(css, /\.results-market-section/)
  assert.match(css, /\.results-header-status/)
})
