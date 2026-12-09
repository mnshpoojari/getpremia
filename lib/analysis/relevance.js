// Runtime compatibility for callers that import this module with a .js suffix.
// TypeScript resolves the exports and public types from the adjacent relevance.ts.
export {
  buildHeuristicRelevanceMap,
  inferDealTargetText,
  isCoreDealRelevant,
} from './relevance.ts'
