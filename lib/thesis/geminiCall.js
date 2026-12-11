import { currentTimer } from './timing.ts'
import { withModelTimeout } from './timeout.js'

function purposeFor(label) {
  return ['parse', 'maturity', 'relevance', 'translate', 'premia_read'].includes(label)
    ? label
    : label === 'translation' ? 'translate' : 'synthesis'
}

/** Invoke the Gemini SDK through an injectable client, preserving production logging and limits. */
export async function callGeminiWithClient({ client, model, prompt, generationConfig, googleSearch = false, timer = currentTimer(), label = '', timeoutMs, usage: usageOut }) {
  const generativeModel = client.getGenerativeModel({
    model,
    generationConfig,
    ...(googleSearch ? { tools: [{ googleSearchRetrieval: {} }] } : {}),
  })
  const purpose = purposeFor(label)
  const started = Date.now()
  const execute = async () => {
    try {
      const result = await generativeModel.generateContent(prompt)
      const metadata = result.response.usageMetadata
      const thinking = metadata?.thoughtsTokenCount ?? 0
      if (usageOut) {
        usageOut.thinkingTokens = thinking
        usageOut.outputTokens = metadata?.candidatesTokenCount
      }
      timer?.noteThinking(label || model, thinking)
      timer?.recordGeminiCall(purpose, 200, Date.now() - started)
      return result.response.text()
    } catch (err) {
      const error = err
      const message = String(error?.message ?? err)
      const explicitStatus = Number(error?.status ?? error?.statusCode)
      const parsedStatus = Number.isFinite(explicitStatus)
        ? explicitStatus
        : /\b429\b|quota|rate.?limit|resource.?exhausted/i.test(message)
          ? 429
          : Number(/\b5\d\d\b/.exec(message)?.[0])
      const status = Number.isFinite(parsedStatus) ? parsedStatus : 'error'
      if (/\b429\b|quota|rate.?limit|too many requests|resource.?exhausted/i.test(message)) timer?.noteQuota(model)
      timer?.recordGeminiCall(purpose, status, Date.now() - started)
      throw err
    }
  }
  const call = () => timer ? timer.withGeminiSlot(execute) : execute()
  return withModelTimeout(call(), timeoutMs, label || model)
}
