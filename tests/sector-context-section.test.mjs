import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('sector context selects landscape sections by stable keys and retains source-backed fallback claims', async () => {
  const component = await readFile(new URL('../components/SectorContextSection.tsx', import.meta.url), 'utf8')
  assert.match(component, /\['size_and_growth', 'what_it_is'\]/)
  assert.match(component, /\['structure', 'activity'\]/)
  assert.match(component, /\['structure', 'drivers', 'risks'\]/)
  assert.match(component, /fallbackSource/)
  assert.doesNotMatch(component, /Not loaded/)
})
