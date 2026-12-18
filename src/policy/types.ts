/**
 * Policy contract v1 types (docs/policy-contract.md; ADR-054).
 *
 * The policy layer is separate from the rule outcomes it reads: it emits a
 * disposition and an exit code, never a rewritten RuleResult, completeness,
 * comparison category, or report byte. Provider-neutral by construction — no
 * CI provider, workflow syntax, annotation API, or credential appears here.
 */

/** The six conditions (docs/policy-contract.md §3), in fixed deterministic order. */
export const POLICY_CONDITIONS = [
  'new_failures',
  'existing_failures',
  'indeterminate',
  'incomplete_analysis',
  'unsupported_capability',
  'not_applicable',
] as const;

export type PolicyCondition = (typeof POLICY_CONDITIONS)[number];

/** The three actions (docs/policy-contract.md §4). Case-sensitive, lowercase. */
export const POLICY_ACTIONS = ['block', 'warn', 'ignore'] as const;

export type PolicyAction = (typeof POLICY_ACTIONS)[number];

/** Default policy table (docs/policy-contract.md §6): baseline-aware, non-disruptive. */
export const DEFAULT_POLICY_CONDITIONS: Readonly<Record<PolicyCondition, PolicyAction>> = {
  new_failures: 'block',
  existing_failures: 'warn',
  indeterminate: 'warn',
  incomplete_analysis: 'warn',
  unsupported_capability: 'warn',
  not_applicable: 'ignore',
};

/** One policy exception: exact rule id + optional condition + action + reason (§7). */
export interface PolicyException {
  rule: string;
  condition?: PolicyCondition;
  action: PolicyAction;
  reason: string;
}

/** Resolved policy configuration: every condition filled (defaults applied). */
export interface PolicyConfig {
  conditions: Record<PolicyCondition, PolicyAction>;
  exceptions: PolicyException[];
}

/** Aggregate disposition vocabulary (distinct from RuleResult / EvaluationStatus). */
export type PolicyDisposition = 'BLOCKED' | 'WARNED' | 'CLEAR';

/** Rule verdict outcomes the policy layer reads (never writes). */
export type PolicyRuleOutcome = 'PASS' | 'FAIL' | 'INDETERMINATE' | 'N/A';

/** Baseline comparison categories (docs/baseline-contract.md §4), read-only input. */
export type PolicyComparisonCategory =
  | 'new'
  | 'resolved'
  | 'persistent'
  | 'changed'
  | 'newly_indeterminate'
  | 'newly_applicable'
  | 'no_longer_applicable'
  | 'unmatched_ambiguous'
  | 'not_comparable';

/** One finding/verdict as read by policy evaluation. */
export interface PolicyFindingItem {
  ruleId: string;
  outcome: PolicyRuleOutcome;
  /** Baseline comparison category for this item, when a comparable baseline exists. */
  comparisonCategory?: PolicyComparisonCategory;
  /** Baseline counterpart outcome (only meaningful with `comparisonCategory: 'changed'`). */
  baselineOutcome?: PolicyRuleOutcome;
  /** True when the scope/adapter is unsupported capability (INDETERMINATE split). */
  unsupportedCapability?: boolean;
}

/** Run-level state the policy layer reads for `incomplete_analysis`. */
export interface PolicyRunInput {
  completeness: 'COMPLETE' | 'INCOMPLETE' | 'NOT_APPLICABLE';
  analysisStatus: 'SUCCESS' | 'UNSUPPORTED' | 'FAILED';
  /** At least one scope reached a verdict (the current exit-0 condition). */
  producedVerdict: boolean;
}

/** Complete input to `evaluatePolicy`. */
export interface PolicyInput {
  findings: readonly PolicyFindingItem[];
  run: PolicyRunInput;
}

/** Disposition for one matched condition. */
export interface PolicyConditionResult {
  condition: PolicyCondition;
  /** Effective action (strongest action among matched items after exceptions). */
  action: PolicyAction;
  /** Configured action for the condition before exceptions. */
  configuredAction: PolicyAction;
  /** Number of matching items (run-level `incomplete_analysis` is 0 or 1). */
  count: number;
  /** Matching rule ids (sorted unique); empty for the run-level condition. */
  rules: string[];
  /** Exceptions that changed an action for at least one matching item. */
  appliedExceptions: PolicyException[];
}

/** Policy outcome: disposition, exit code, and per-condition disclosure. */
export interface PolicyEvaluation {
  disposition: PolicyDisposition;
  /** Policy-owned exit code: BLOCKED → 1, WARNED/CLEAR → 0 (existing 0/1/2 codes only). */
  exitCode: number;
  /** Matched conditions only, in fixed POLICY_CONDITIONS order (zero-match = absent). */
  conditions: PolicyConditionResult[];
  /** True when `incomplete_analysis` matched, regardless of its action. */
  incompleteAnalysis: boolean;
}
