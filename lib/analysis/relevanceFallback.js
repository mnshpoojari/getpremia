const transientProviderFailure = error => {
  const message = String(error?.message ?? error)
  const explicitStatus = Number(error?.status ?? error?.statusCode)
  const status = Number.isFinite(explicitStatus)
    ? explicitStatus
    : Number(/\b429\b/.exec(message)?.[0] ?? /\b5\d\d\b/.exec(message)?.[0] ?? (/quota|rate.?limit|resource.?exhausted/i.test(message) ? 429 : NaN))
  return status === 429 || (status >= 500 && status <= 599)
}

export async function withRelevanceFallback(request, fallback, wait = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  try {
    return await request()
  } catch (firstError) {
    if (transientProviderFailure(firstError)) {
      await wait(1_000)
      try {
        return await request()
      } catch (secondError) {
        return fallback(secondError)
      }
    }
    return fallback(firstError)
  }
}
