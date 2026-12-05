import { GoogleGenerativeAI, type GenerationConfig } from '@google/generative-ai'
import { currentTimer } from './timing'
import { retryAIRequest } from './aiRetry.js'
import { GeminiTimeoutError, withModelTimeout } from './timeout.js'
import { MODELS } from './models.js'

// Every Gemini model name used by the thesis flow and the analyse route lives here.
// Change a name (or set the env var) to switch models; no other file needs to change.
export { MODELS }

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

// Five short sections need enough output room to keep the final So what paragraph intact.
export const WRITER_MAX_OUTPUT_TOKENS = 2_400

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
  bypassCircuitBreaker?: boolean
  googleSearch?: boolean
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
  if (priorFailure && !opts.bypassCircuitBreaker) throw new AIProviderUnavailableError(priorFailure as AIUnavailableReason)
  const generationConfig = {
    ...(opts.json ? { responseMimeType: 'application/json' } : {}),
    ...(opts.temperature != null ? { temperature: opts.temperature } : {}),
    ...(opts.maxOutputTokens ? { maxOutputTokens: opts.maxOutputTokens } : {}),
    thinkingConfig: { thinkingBudget: 0 },
  } as GenerationConfig
  const generativeModel = getClient().getGenerativeModel({
    model,
    generationConfig,
    ...(opts.googleSearch ? { tools: [{ googleSearchRetrieval: {} }] } : {}),
  })
  const timer = currentTimer()
  const label = opts.label ?? ''
  const purpose = ['parse', 'maturity', 'relevance', 'translate', 'premia_read'].includes(label)
    ? label
    : label === 'translation' ? 'translate' : 'synthesis'
  const started = Date.now()
  const execute = async () => {
    try {
      const result = await generativeModel.generateContent(prompt)
      const usage = result.response.usageMetadata as UsageMetadata | undefined
      const thinking = usage?.thoughtsTokenCount ?? 0
      if (opts.usage) {
        opts.usage.thinkingTokens = thinking
        opts.usage.outputTokens = usage?.candidatesTokenCount
      }
      currentTimer()?.noteThinking(opts.label ?? model, thinking)
      timer?.recordGeminiCall(purpose, 200, Date.now() - started)
      return result.response.text()
    } catch (err) {
      const error = err as { status?: number; statusCode?: number; message?: string }
      const message = String(error?.message ?? err)
      const explicitStatus = Number(error?.status ?? error?.statusCode)
      const parsedStatus = Number.isFinite(explicitStatus)
        ? explicitStatus
        : /\b429\b|quota|rate.?limit|resource.?exhausted/i.test(message)
          ? 429
          : Number(/\b5\d\d\b/.exec(message)?.[0])
      const status = Number.isFinite(parsedStatus) ? parsedStatus : 'error'
      if (isQuotaError(err)) currentTimer()?.noteQuota(model)
      timer?.recordGeminiCall(purpose, status, Date.now() - started)
      throw err
    }
  }
  const call = () => timer ? timer.withGeminiSlot(execute) : execute()
  return withModelTimeout(call(), opts.timeoutMs ?? ANALYSE_CALL_TIMEOUT_MS, opts.label ?? model)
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
