const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”',
}

function decodeCodePoint(value, radix) {
  const codePoint = Number.parseInt(value, radix)
  if (!Number.isFinite(codePoint) || codePoint < 0 || codePoint > 0x10ffff) return ' '
  try { return String.fromCodePoint(codePoint) } catch { return ' ' }
}

export function decodeHtmlEntities(value) {
  let text = String(value ?? '')
  // Resolve a small number of nested encodings without touching normal text.
  for (let pass = 0; pass < 3; pass++) {
    const decoded = text
      .replace(/&#x([\da-f]+);/gi, (_, hex) => decodeCodePoint(hex, 16))
      .replace(/&#(\d+);/g, (_, decimal) => decodeCodePoint(decimal, 10))
      .replace(/&([a-z]+);/gi, (entity, name) => NAMED_ENTITIES[name.toLowerCase()] ?? entity)
    if (decoded === text) break
    text = decoded
  }
  return text.replace(/\u00a0/g, ' ')
}

export function decodeTextTree(value) {
  if (typeof value === 'string') return decodeHtmlEntities(value)
  if (Array.isArray(value)) return value.map(decodeTextTree)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, decodeTextTree(child)]))
  }
  return value
}
