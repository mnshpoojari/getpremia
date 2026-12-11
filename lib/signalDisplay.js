export function signalDisplayState(direction, core90d, directionalThreshold) {
  if (Number(core90d) === 0) return { key: 'LIMITED COVERAGE', label: 'Limited Coverage' }
  if (Number(core90d) > 0 && Number(core90d) < Number(directionalThreshold)) {
    return { key: 'TOO EARLY TO CALL', label: 'Too Early to Call' }
  }
  if (direction === 'Early signal (limited data)') return { key: 'EARLY SIGNAL (LIMITED DATA)', label: 'Early signal · limited data' }
  if (direction === 'Insufficient Data') return { key: 'INSUFFICIENT DATA', label: 'Insufficient Data' }
  return null
}
