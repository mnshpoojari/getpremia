export function postThesisInputs(inputs, fetcher = fetch) {
  return fetcher('/api/thesis', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(inputs),
    signal: AbortSignal.timeout(55_000),
  })
}
