// The validator removes unsupported thin-data claims; this pass preserves the
// required two-section analysis without appending a separate signal-only section.
export function applySignalSectionGuard(thesisText) {
  return String(thesisText ?? '').trim()
}
