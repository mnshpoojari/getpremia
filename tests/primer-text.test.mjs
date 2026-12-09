import test from 'node:test'
import assert from 'node:assert/strict'
import { cleanPrimerClaimText, dedupePrimerClaims } from '../lib/queries/primerText.js'

test('primer line removes duplicate topic and publisher attribution', () => {
  assert.equal(
    cleanPrimerClaimText('Fintech in United States: According to Example Research (2025), according to Example Research, payments are shifting online.'),
    'According to Example Research (2025), payments are shifting online.',
  )
})

test('primer line removes a trailing duplicate source label after an entity-decoded claim', () => {
  assert.equal(
    cleanPrimerClaimText('According to Forbes (2026-03-25), Revolut: The Fintech’s Blueprint For Success In The United States &nbsp;&nbsp; Forbes.'),
    'According to Forbes (2026-03-25), Revolut: The Fintech’s Blueprint For Success In The United States',
  )
})

test('primer claims dedupe repeated claims even if the attribution repeats', () => {
  const claims = [
    { text: 'According to Example Research, Payments are shifting online.', sourceIds: ['1'] },
    { text: 'According to Example Research (2025), payments are shifting online.', sourceIds: ['2'] },
  ]
  assert.equal(dedupePrimerClaims(claims).length, 1)
})
