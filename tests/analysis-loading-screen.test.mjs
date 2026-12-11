import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('analysis loading screen uses the dossier layout and live animation hooks', async () => {
  const [page, css] = await Promise.all([
    readFile(new URL('../app/results/page.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../app/globals.css', import.meta.url), 'utf8'),
  ])

  assert.match(page, /analysis-loading-dossier/)
  assert.match(page, /analysis-loading-telemetry/)
  assert.match(page, /window\.requestAnimationFrame\(update\)/)
  assert.match(page, /analysis-loading-progress-track/)
  assert.match(page, /onCancel/)
  assert.match(css, /@keyframes analysis-active-dot/)
  assert.match(css, /@keyframes analysis-glow-breathe/)
  assert.match(css, /@media \(max-width: 760px\)/)
  assert.match(css, /prefers-reduced-motion: reduce/)
})
