import { GoogleGenerativeAI, type GenerationConfig } from '@google/generative-ai'
import { currentTimer } from './timing'
import { retryAIRequest } from './aiRetry.js'
import { GeminiTimeoutError, withModelTimeout } from './timeout.js'

// Every Gemini model name used by the thesis flow and the analyse route lives here.
// Change a name (or set the env var) to switch models; no other file needs to change.
const LITE = process.env.THESIS_LITE_MODEL || 'gemini-2.5-flash-lite'
const FULL = 'gemini-2.5-flash'

export const MODELS = {
  writer: process.env.THESIS_WRITER_MODEL || FULL,
  writerRetry: process.env.THESIS_WRITER_RETRY_MODEL || LITE,
  critic: process.env.THESIS_CRITIC_MODEL || LITE,
  extraction: process.env.THESIS_EXTRACTION_MODEL || LITE,
  parse: LITE,
  maturity: LITE,
  relevance: process.env.THESIS_RELEVANCE_MODEL || LITE,
  translation: LITE,
  premiaRead: LITE,
} as const

// The critic and the one retry are off by default; set THESIS_CRITIC_ENABLED=true to bring them back.
export function criticEnabled(): boolean {
  return String(process.env.THESIS_CRITIC_ENABLED ?? '').toLowerCase() === 'true'
}

export const THESIS_DEADLINE_MS = 55_000

// Per-call ceilings for Gemini calls made through generateContent (the analyse route). The thesis writer keeps THESIS_DEADLINE_MS.
// Keep individual provider attempts short enough that a failed provider cannot
// consume the route's full Vercel execution budget.
export const ANALYSE_CALL_TIMEOUT_MS = 2_500
export const PREMIA_READ_TIMEOUT_MS = 2_500
export const AI_MAX_RETRIES = 2
export const AI_RETRY_BASE_DELAY_MS = 250

export type AIUnavailableReason = 'disabled' | 'rate_limit' | 'timeout' | 'provider'

export class AIProviderUnavailableError extends Error {
  readonly reason: AIUnavailableReason
  constructor(reason: AIUnavailableReason, message?: string) {
    super(message ?? `AI provider unavailable: ${reason}`)
    this.name = 'AIProviderUnavailableError'
    this.reason = reason
  }
}

export function aiDisabled(): boolean {
  return /^(?:1|true|yes|on)$/i.test(process.env.PREMIA_DISABLE_AI ?? '')
}

export function getAIStatusNote(): string | null {
  const flags = currentTimer()?.flags
  if (aiDisabled() || flags?.ai_disabled === true) {
    return 'AI disabled by PREMIA_DISABLE_AI; deterministic fallbacks were used.'
  }
  if (flags?.ai_provider_unavailable === 'rate_limit') {
    return 'Background research unavailable (provider rate limit); deterministic fallbacks were used.'
  }
  if (flags?.ai_provider_unavailable === 'timeout') {
    return 'Background research unavailable (provider timeout); deterministic fallbacks were used.'
  }
  if (flags?.ai_provider_unavailable) {
    return 'Background research unavailable (AI provider error); deterministic fallbacks were used.'
  }
  return null
}

export { GeminiTimeoutError }

// Seven sections of plain prose come to roughly 1,500–2,500 tokens; this leaves headroom without allowing runaway output.
export const WRITER_MAX_OUTPUT_TOKENS = 1_000

let client: GoogleGenerativeAI | null = null
function getClient(): GoogleGenerativeAI {
  if (!client) client = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!)
  return client
}

export function isQuotaError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err)
  return /\b429\b|quota|rate.?limit|too many requests|resource.?exhausted/i.test(msg)
}

export type CallModelOptions = {
  json?: boolean
  timeoutMs?: number
  temperature?: number
  maxOutputTokens?: number
  // Filled in with the token counts the API reports, so callers can confirm thinking is off.
  usage?: { thinkingTokens?: number; outputTokens?: number }
  label?: string
}

type UsageMetadata = { thoughtsTokenCount?: number; candidatesTokenCount?: number }

// Gemini only. The installed SDK's types do not include thinkingConfig, but it forwards generationConfig as-is,
// so thinkingBudget: 0 reaches the API; the reported thinking-token count is the proof.
export async function callModel(model: string, prompt: string, opts: CallModelOptions = {}): Promise<string> {
  if (aiDisabled()) {
    if (currentTimer()) currentTimer()!.flags.ai_disabled = true
    throw new AIProviderUnavailableError('disabled')
  }
  const priorFailure = currentTimer()?.flags.ai_provider_unavailable
  if (priorFailure) throw new AIProviderUnavailableError(priorFailure as AIUnavailableReason)
  const generationConfig = {
    ...(opts.json ? { responseMimeType: 'application/json' } : {}),
    ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
    ...(opts.maxOutputTokens ? { maxOutputTokens: opts.maxOutputTokens } : {}),
    thinkingConfig: { thinkingBudget: 0 },
  } as GenerationConfig
  const generativeModel = getClient().getGenerativeModel({ model, generationConfig })
  const call = generativeModel.generateContent(prompt).then(result => {
    const usage = result.response.usageMetadata as UsageMetadata | undefined
    const thinking = usage?.thoughtsTokenCount ?? 0
    if (opts.usage) {
      opts.usage.thinkingTokens = thinking
      opts.usage.outputTokens = usage?.candidatesTokenCount
    }
    currentTimer()?.noteThinking(opts.label ?? model, thinking)
    return result.response.text()
  }).catch(err => {
    if (isQuotaError(err)) currentTimer()?.noteQuota(model)
    throw err
  })
  return withModelTimeout(call, opts.timeoutMs ?? ANALYSE_CALL_TIMEOUT_MS, opts.label ?? model)
}

function retryable(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err)
  return isQuotaError(err) || /\b(?:408|500|502|503|504)\b|fetch failed|ECONNRESET|ETIMEDOUT|network error/i.test(message)
}

function failureReason(err: unknown): AIUnavailableReason {
  if (err instanceof AIProviderUnavailableError) return err.reason
  if (isQuotaError(err)) return 'rate_limit'
  if (err instanceof GeminiTimeoutError || /timed out|timeout/i.test(err instanceof Error ? err.message : String(err))) return 'timeout'
  return 'provider'
}

/** AI calls used by the analysis route: bounded attempts, exponential backoff, and a request-scoped circuit breaker. */
export async function callAnalysisModel(model: string, prompt: string, opts: CallModelOptions = {}): Promise<string> {
  if (aiDisabled()) {
    if (currentTimer()) currentTimer()!.flags.ai_disabled = true
    throw new AIProviderUnavailableError('disabled')
  }
  const existingFailure = currentTimer()?.flags.ai_provider_unavailable as AIUnavailableReason | undefined
  if (existingFailure) throw new AIProviderUnavailableError(existingFailure)

  let lastError: unknown
  const timeoutMs = opts.timeoutMs ?? (opts.label === 'premia_read' ? PREMIA_READ_TIMEOUT_MS : ANALYSE_CALL_TIMEOUT_MS)
  try {
    return await retryAIRequest(
      () => callModel(model, prompt, { ...opts, timeoutMs }),
      { maxRetries: AI_MAX_RETRIES, baseDelayMs: AI_RETRY_BASE_DELAY_MS, isRetryable: retryable },
    )
  } catch (err) {
    lastError = err
  }

  const reason = failureReason(lastError)
  if (currentTimer()) currentTimer()!.flags.ai_provider_unavailable = reason
  throw lastError instanceof Error ? lastError : new AIProviderUnavailableError(reason)
}
