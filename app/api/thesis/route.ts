import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { generateThesis, type ThesisParams, type ThesisResult } from '@/lib/thesis'
import { THESIS_DEADLINE_MS } from '@/lib/thesis/config'
import { readThesisCache, writeThesisCache, warmSupabase } from '@/lib/thesis/cache'
import { runWithTimer, StageTimer } from '@/lib/thesis/timing'

export const maxDuration = 60

const MAX_BODY_BYTES = 64 * 1024
const MAX_DEAL_ITEMS = 15
const RATE_LIMIT = 5
const RATE_WINDOW_MS = 60_000

// Best-effort, per serverless instance.
const hits = new Map<string, number[]>()

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get('x-forwarded-for')
  return (fwd?.split(',')[0]?.trim()) || req.headers.get('x-real-ip') || 'unknown'
}

function rateLimited(ip: string): boolean {
  const now = Date.now()
  const recent = (hits.get(ip) ?? []).filter(t => now - t < RATE_WINDOW_MS)
  if (recent.length >= RATE_LIMIT) {
    hits.set(ip, recent)
    return true
  }
  recent.push(now)
  hits.set(ip, recent)
  if (hits.size > 5000) {
    hits.forEach((times, key) => {
      if (times.every(t => now - t >= RATE_WINDOW_MS)) hits.delete(key)
    })
  }
  return false
}

function originAllowed(req: NextRequest): boolean {
  const source = req.headers.get('origin') ?? req.headers.get('referer')
  if (!source) return false
  let sourceHost: string
  try {
    sourceHost = new URL(source).host
  } catch {
    return false
  }
  const allowed = new Set<string>()
  const host = req.headers.get('host')
  if (host) allowed.add(host)
  if (process.env.NEXT_PUBLIC_APP_URL) {
    try { allowed.add(new URL(process.env.NEXT_PUBLIC_APP_URL).host) } catch { /* ignore */ }
  }
  return allowed.has(sourceHost)
}

const str = (v: unknown, max: number): string | null =>
  typeof v === 'string' ? v.slice(0, max) : null
const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const resultLog = (result: ThesisResult, cache: string) => ({
  cache,
  writer_ms: result.meta.writer_ms,
  validator_ms: result.meta.validator_ms,
  guard_ms: result.meta.guard_ms,
  writer_output_tokens: result.meta.writer_output_tokens,
  writer_ms_per_100_tokens: result.meta.writer_ms_per_100_tokens,
  fallback: result.meta.fallback,
  fallback_reason: result.meta.fallback_reason,
})

// Never let a cache write hold the response for longer than this.
const CACHE_WRITE_CAP_MS = 500

export async function POST(req: NextRequest) {
  // One clock for the whole handler: the 9 s deadline starts here, not when generation starts.
  const requestStart = Date.now()
  const deadlineAt = requestStart + THESIS_DEADLINE_MS
  const timer = new StageTimer()
  warmSupabase()
  const earlyJson = (payload: Record<string, unknown>, status: number) => {
    timer.logGeminiSummary()
    return NextResponse.json(payload, { status })
  }

  const checksStart = Date.now()
  if (!originAllowed(req)) {
    return earlyJson({ error: 'Forbidden' }, 403)
  }
  if (rateLimited(clientIp(req))) {
    return earlyJson({ error: 'Too many requests' }, 429)
  }
  timer.add('origin_rate_check', checksStart, Date.now())

  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > MAX_BODY_BYTES) {
    return earlyJson({ error: 'Request too large' }, 413)
  }
  const bodyStart = Date.now()
  const raw = await req.text()
  timer.add('body_read', bodyStart, Date.now())
  if (Buffer.byteLength(raw, 'utf8') > MAX_BODY_BYTES) {
    return earlyJson({ error: 'Request too large' }, 413)
  }

  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw)
  } catch {
    return earlyJson({ error: 'Invalid JSON' }, 400)
  }
  if (!body || typeof body !== 'object') {
    return earlyJson({ error: 'Invalid body' }, 400)
  }

  const userInput = str(body.userInput, 500)?.trim()
  const sector = str(body.sector, 200)
  const searchTopic = str(body.searchTopic, 300)?.trim() || undefined
  const rawQuery = str(body.rawQuery, 300)?.trim() || searchTopic
  const subSector = str(body.subSector, 200)?.trim() || undefined
  const sectorPrimer = Array.isArray(body.sectorPrimer) ? body.sectorPrimer.slice(0, 12) : []
  const geography = str(body.geography, 200)
  const consensusState = str(body.consensusState, 100)
  const signalTier = str(body.signalTier, 50)
  const count30d = num(body.count30d)
  const count90d = num(body.count90d)
  const count365d = num(body.count365d)
  const mediaCount90d = num(body.mediaCount90d)
  const confidencePercent = num(body.confidencePercent)
  const sourceCount = num(body.sourceCount)
  const activeMonths = num(body.activeMonths)
  if (
    !userInput || sector === null || geography === null || consensusState === null || signalTier === null ||
    count30d === null || count90d === null || count365d === null || mediaCount90d === null ||
    confidencePercent === null || sourceCount === null || activeMonths === null ||
    !Array.isArray(body.synthesisItems)
  ) {
    return earlyJson({ error: 'Missing or invalid fields' }, 400)
  }

  const expansionDescription = body.expansionDescription == null ? null : str(body.expansionDescription, 1000)
  const marketContext = body.marketContext && typeof body.marketContext === 'object'
    ? (body.marketContext as ThesisParams['marketContext'])
    : null
  const rawAnalysisContext = body.analysisContext && typeof body.analysisContext === 'object'
    ? body.analysisContext as Record<string, unknown>
    : null
  const rawClassification = rawAnalysisContext?.classification && typeof rawAnalysisContext.classification === 'object'
    ? rawAnalysisContext.classification as Record<string, unknown>
    : null
  const numericRecord = (value: unknown): Record<string, number> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])))
  }
  const analysisContext: ThesisParams['analysisContext'] = rawClassification
    ? {
        classification: {
          direction: str(rawClassification.direction, 80) ?? signalTier,
          strength: str(rawClassification.strength, 40) ?? 'unknown',
          scope: str(rawClassification.scope, 80) ?? 'unknown',
          rule: str(rawClassification.rule, 120) ?? 'unknown',
          scopeLabel: str(rawClassification.scopeLabel, 500) ?? 'not supplied',
        },
        counts: numericRecord(rawAnalysisContext?.counts),
        rules: numericRecord(rawAnalysisContext?.rules),
      }
    : undefined

  try {
    const items = body.synthesisItems.slice(0, MAX_DEAL_ITEMS).flatMap((raw): ThesisParams['synthesisItems'] => {
      if (!raw || typeof raw !== 'object') return []
      const r = raw as Record<string, unknown>
      return [{
        title: str(r.title, 300) ?? undefined,
        url: str(r.url, 1000) ?? undefined,
        published_date: str(r.published_date, 40) ?? undefined,
        source: str(r.source, 200) ?? undefined,
      }]
    })
    const backgroundSources = Array.isArray(body.backgroundSources) ? body.backgroundSources.slice(0, 12).flatMap((raw): NonNullable<ThesisParams['backgroundSources']> => {
      if (!raw || typeof raw !== 'object') return []
      const r = raw as Record<string, unknown>
      const title = str(r.title, 300)
      const content = str(r.content, 1200)
      const source = str(r.source, 200)
      const url = str(r.url, 1000)
      const date = str(r.date, 40)
      return title && content && source && url && date && /^https?:\/\//i.test(url)
        ? [{ title, content, source, url, date }]
        : []
    }) : []
    const params: ThesisParams = {
      userInput,
      sector,
      searchTopic,
      rawQuery,
      subSector,
      sectorPrimer,
      geography,
      consensusState,
      count30d,
      count90d,
      count365d,
      mediaCount90d,
      synthesisItems: items,
      backgroundSources,
      analysisContext,
      marketContext,
      signalTier,
      confidencePercent,
      sourceCount,
      activeMonths,
      expansionDescription,
    }
    const cacheIdentity = `${createHash('sha256').update(JSON.stringify({
      version: 2,
      signalTier,
      searchTopic,
      analysisContext,
      backgroundSourceUrls: backgroundSources.map(source => source.url),
    })).digest('hex')}\n${userInput}`
    // Dev-only switch so the eval script can turn the critic on; production always follows THESIS_CRITIC_ENABLED.
    const criticOverride = process.env.NODE_ENV !== 'production' && typeof body.critic === 'boolean' ? body.critic : undefined

    // The critic path is for the eval script and is allowed to run past the 9 s deadline.
    const useDeadline = criticOverride === undefined ? deadlineAt : undefined
    const respond = (payload: Pick<ThesisResult, 'thesis' | 'thesis_sources' | 'meta'>, extra: Record<string, unknown>) => {
      const serialiseStart = Date.now()
      const body = JSON.stringify({ thesis: payload.thesis, thesis_sources: payload.thesis_sources, meta: payload.meta })
      timer.add('response_serialise', serialiseStart, Date.now())
      console.log('[thesis-timing]', JSON.stringify({
        thesis: userInput.slice(0, 80),
        ...extra,
        ...timer.summary(),
        handler_ms: Date.now() - requestStart,
      }))
      timer.logGeminiSummary()
      return new NextResponse(body, { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (criticOverride === undefined) {
      // The cache read and generation start together. On a hit the cached thesis is returned at once and
      // generation is stopped before the writer call; on a miss nothing has been lost waiting for the cache.
      const cachePromise = timer.time('cache_read', () => readThesisCache(cacheIdentity))
      const proceed = cachePromise.then(c => c === null)
      const generation = runWithTimer(timer, () => generateThesis(params, { deadlineAt: useDeadline, proceed }))
      generation.catch(() => undefined)
      const cached = await cachePromise
      if (cached) return respond(cached, { cache: 'hit' })
      const result = await generation
      await timer.time('cache_write', () => Promise.race([
        writeThesisCache(cacheIdentity, result),
        new Promise<void>(resolve => setTimeout(resolve, CACHE_WRITE_CAP_MS)),
      ]))
      return respond(result, resultLog(result, 'miss'))
    }
    const result = await runWithTimer(timer, () => generateThesis(params, { critic: criticOverride }))
    return respond(result, resultLog(result, 'bypass'))
  } catch (error: unknown) {
    console.error('Thesis error:', error instanceof Error ? error.message : error)
    timer.logGeminiSummary()
    return NextResponse.json({ error: 'Thesis generation failed' }, { status: 500 })
  }
}
