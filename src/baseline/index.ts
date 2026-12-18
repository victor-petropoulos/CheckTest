/** Baseline owning layer (docs/baseline-contract.md; ADR-053). */

export * from './types';
export { baselineFromReport, serializeBaseline, normalizeRepoPath, normalizeEvidenceId } from './project';
export type { BaselineProjectionContext } from './project';
export {
  validateBaselineDocument,
  validateBaselineText,
  assertValidBaselineText,
  assertValidBaselineDocument,
} from './validate';
export { readBaselineText, readAndValidateBaseline, baselineExists, writeBaselineAtomic } from './storage';
export type { BaselineWriteMode } from './storage';
export { compareBaselines, COMPARISON_CATEGORIES, COMPARISON_CATEGORY_LABELS } from './compare';
export type { ComparisonCategory, ComparisonCounts, ComparisonEntry, ComparisonResult } from './compare';
export {
  buildComparisonReportPayload,
  serializeComparisonReportJson,
  renderComparisonReport,
  COMPARISON_COUNT_LABELS,
} from './report';
export type { ComparisonReportInput, ComparisonReportPayload } from './report';
export { evaluateComparability } from './comparability';
export type {
  AdapterChange,
  CapabilityChange,
  ComparabilityInputId,
  ComparabilityInputResult,
  ComparabilityResult,
  ComparabilityState,
  ComparabilityStatus,
  ComparisonContext,
  RuleSetChanges,
} from './comparability';
