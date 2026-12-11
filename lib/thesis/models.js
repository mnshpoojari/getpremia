const LITE = process.env.THESIS_LITE_MODEL || 'gemini-2.5-flash-lite'
const FULL = 'gemini-2.5-flash'

export const MODELS = {
  writer: process.env.THESIS_WRITER_MODEL || FULL,
  writerRetry: process.env.THESIS_WRITER_RETRY_MODEL || LITE,
  critic: process.env.THESIS_CRITIC_MODEL || LITE,
  extraction: process.env.THESIS_EXTRACTION_MODEL || LITE,
  parse: LITE,
  maturity: LITE,
  relevance: LITE,
  translation: LITE,
  premiaRead: LITE,
}
