import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { signalDisplayState } from '../lib/signalDisplay.js'

test('zero-deal display label changes without mutating internal classification', async () => {
  const classification = { direction: 'Insufficient Data' }
  assert.deepEqual(signalDisplayState(classification.direction, 0, 2), { key: 'LIMITED COVERAGE', label: 'Limited Coverage' })
  assert.equal(classification.direction, 'Insufficient Data')
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /label: 'Limited Coverage'/)
  assert.match(page, /results-hero-description[\s\S]*?Premia&apos;s tracked sources captured few qualifying deals for \{data\.query\.sector\} in \{data\.query\.geography\}/)
})

test('sub-threshold deal count displays Too Early to Call without mutating internal classification', async () => {
  const classification = { direction: 'Early signal (limited data)' }
  assert.deepEqual(signalDisplayState(classification.direction, 1, 2), { key: 'TOO EARLY TO CALL', label: 'Too Early to Call' })
  assert.equal(classification.direction, 'Early signal (limited data)')
  const page = await readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8')
  assert.match(page, /label: 'Too Early to Call'/)
  assert.match(page, /results-print-meta">\{meta\.label\}/)
  assert.match(page, /state: signalDisplayState\(data\.classification\.direction, data\.counts\.core90d, data\.rules\.MIN_CORE_DEALS_FOR_DIRECTIONAL\)\?\.label/)
})
