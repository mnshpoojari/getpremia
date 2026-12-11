import test from 'node:test'
import assert from 'node:assert/strict'
import { decodeHtmlEntities, decodeTextTree } from '../lib/thesis/displayText.js'
import { normaliseThesisMarkdown } from '../lib/thesis/format.js'

test('rendered text decodes named, numeric and nested HTML entities', () => {
  assert.equal(decodeHtmlEntities('Deals&nbsp;&amp; growth'), 'Deals & growth')
  assert.deepEqual(decodeTextTree({ title: 'U.S.&nbsp;market', rows: ['A &amp; B'] }), { title: 'U.S. market', rows: ['A & B'] })
})

test('thesis formatting strips raw [S#] markers before rendering', () => {
  const rendered = normaliseThesisMarkdown('Market context [S1] supports the view.\n\n[S2] More detail.')
  assert.equal(rendered, 'Market context supports the view.\n\nMore detail.')
  assert.doesNotMatch(rendered, /\[S\d+\]/)
})
