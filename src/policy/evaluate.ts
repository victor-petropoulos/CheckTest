/**
 * Pure policy evaluation (docs/policy-contract.md §2–§4, §7; ADR-054).
 *
 * Deterministic: same (config, input) → same disposition, exit code, and
 * per-condition disclosure. Reads findings and run state; never mutates them
 * and never rewrites outcomes (INDETERMINATE stays INDETERMINATE under ignore;
 * FAIL stays FAIL under warn; ignore ≠ PASS).
 */

import {
  POLICY_ACTIONS,
  POLICY_CONDITIONS,
  type PolicyAction,
  type PolicyCondition,
  type PolicyConditionResult,
  type PolicyConfig,
  type PolicyEvaluation,
  type PolicyException,
  type PolicyFindingItem,
  type PolicyInput,
  type PolicyRunInput,
} from './types';

/** Action precedence: block > warn > ignore. */
const ACTION_RANK: Readonly<Record<PolicyAction, number>> = { ignore: 0, warn: 1, block: 2 };

function stronger(a: PolicyAction, b: PolicyAction): PolicyAction {
  return ACTION_RANK[a] >= ACTION_RANK[b] ? a : b;
}

/** FAIL classification: new only when a comparable baseline confirms it (§3 rule 2). */
function isNewFailure(item: PolicyFindingItem): boolean {
  if (item.comparisonCategory === 'new') return true;
  if (item.comparisonCategory === 'changed') {
    return item.baselineOutcome !== undefined && item.baselineOutcome !== 'FAIL';
  }
  return false;
}

/** Verdict class first (§3 rule 1): at most one condition per finding item. */
function classifyFinding(item: PolicyFindingItem): PolicyCondition | null {
  switch (item.outcome) {
    case 'FAIL':
      return isNewFailure(item) ? 'new_failures' : 'existing_failures';
    case 'INDETERMINATE':
      return item.unsupportedCapability === true ? 'unsupported_capability' : 'indeterminate';
    case 'N/A':
      return 'not_applicable';
    case 'PASS':
      return null;
  }
}

/** Run-level `incomplete_analysis` (§3 rule 3): independent of finding conditions. */
function isIncompleteAnalysis(run: PolicyRunInput): boolean {
  return run.completeness === 'INCOMPLETE' || run.analysisStatus === 'FAILED' || !run.producedVerdict;
}

interface ExceptionLookup {
  exact: Map<string, PolicyException>;
  ruleOnly: Map<string, PolicyException>;
}

function buildExceptionLookup(exceptions: readonly PolicyException[]): ExceptionLookup {
  const exact = new Map<string, PolicyException>();
  const ruleOnly = new Map<string, PolicyException>();
  for (const exception of exceptions) {
    if (exception.condition === undefined) {
      ruleOnly.set(exception.rule, exception);
    } else {
      exact.set(`${exception.rule}|${exception.condition}`, exception);
    }
  }
  return { exact, ruleOnly };
}

/** Most specific exception wins: (rule, condition) beats rule-only (§7). */
function findException(
  lookup: ExceptionLookup,
  ruleId: string,
  condition: PolicyCondition,
): PolicyException | undefined {
  return lookup.exact.get(`${ruleId}|${condition}`) ?? lookup.ruleOnly.get(ruleId);
}

interface ConditionMatch {
  item: PolicyFindingItem;
  condition: PolicyCondition;
  action: PolicyAction;
  exception?: PolicyException;
}

function collectFindingMatches(
  findings: readonly PolicyFindingItem[],
  config: PolicyConfig,
  lookup: ExceptionLookup,
): Map<PolicyCondition, ConditionMatch[]> {
  const matches = new Map<PolicyCondition, ConditionMatch[]>();
  for (const item of findings) {
    const condition = classifyFinding(item);
    if (condition === null) continue;
    const exception = findException(lookup, item.ruleId, condition);
    const action = exception?.action ?? config.conditions[condition];
    const list = matches.get(condition) ?? [];
    list.push({ item, condition, action, ...(exception !== undefined ? { exception } : {}) });
    matches.set(condition, list);
  }
  return matches;
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function buildConditionResult(
  condition: PolicyCondition,
  configuredAction: PolicyAction,
  matches: readonly ConditionMatch[],
  action: PolicyAction,
): PolicyConditionResult {
  const appliedExceptions: PolicyException[] = [];
  for (const match of matches) {
    if (match.exception !== undefined && !appliedExceptions.includes(match.exception)) {
      appliedExceptions.push(match.exception);
    }
  }
  return {
    condition,
    action,
    configuredAction,
    count: matches.length,
    rules: uniqueSorted(matches.map((m) => m.item.ruleId)),
    appliedExceptions,
  };
}

/**
 * Strongest action across a condition's matched items. The configured action
 * is already folded into each match (unless an exception overrides it), so
 * matches alone decide — a weaker exception must not be overridden by the
 * condition default.
 */
function effectiveAction(matches: readonly ConditionMatch[]): PolicyAction {
  let action: PolicyAction = 'ignore';
  for (const match of matches) {
    action = stronger(action, match.action);
  }
  return action;
}

function aggregateDisposition(conditions: readonly PolicyConditionResult[]): PolicyEvaluation['disposition'] {
  if (conditions.some((c) => c.action === 'block')) return 'BLOCKED';
  if (conditions.some((c) => c.action === 'warn')) return 'WARNED';
  return 'CLEAR';
}

/**
 * Evaluate the configured policy over outcomes and run state.
 *
 * Exit-code mapping (P4.2 decision, existing 0/1/2 codes only):
 *   BLOCKED → 1 (policy failure bucket; 1 is the non-zero non-no-verdict code)
 *   WARNED  → 0 (CI succeeds; condition disclosed)
 *   CLEAR   → 0
 * Once a policy is configured, the disposition governs the process exit code.
 * An underlying no-verdict run (the legacy exit-2 state) is classified through
 * `incomplete_analysis`; its report bytes/status stay unchanged. With no
 * `policy` config the policy layer never runs and 0/1/2 behavior is untouched.
 */
export function evaluatePolicy(config: PolicyConfig, input: PolicyInput): PolicyEvaluation {
  const lookup = buildExceptionLookup(config.exceptions);
  const matchesByCondition = collectFindingMatches(input.findings, config, lookup);
  const conditions: PolicyConditionResult[] = [];

  for (const condition of POLICY_CONDITIONS) {
    if (condition === 'incomplete_analysis') {
      if (!isIncompleteAnalysis(input.run)) continue;
      const configuredAction = config.conditions.incomplete_analysis;
      // Run-level condition has no rule id: rule-scoped exceptions do not apply.
      conditions.push({
        condition,
        action: configuredAction,
        configuredAction,
        count: 1,
        rules: [],
        appliedExceptions: [],
      });
      continue;
    }
    const matches = matchesByCondition.get(condition);
    if (matches === undefined || matches.length === 0) continue;
    const configuredAction = config.conditions[condition];
    const action = effectiveAction(matches);
    conditions.push(buildConditionResult(condition, configuredAction, matches, action));
  }

  const disposition = aggregateDisposition(conditions);
  return {
    disposition,
    exitCode: disposition === 'BLOCKED' ? 1 : 0,
    conditions,
    incompleteAnalysis: conditions.some((c) => c.condition === 'incomplete_analysis'),
  };
}

/**
 * Deterministic single-line disclosure for CLI stderr (P4.2; P4.4 renders the
 * PR summary). Names each matched condition, its effective action and count,
 * and every applied exception so deviations from configured policy are
 * auditable.
 */
export function formatPolicyDisclosure(evaluation: PolicyEvaluation): string {
  const parts = evaluation.conditions.map((entry) => {
    const base = `${entry.condition}=${entry.action}:${entry.count}`;
    if (entry.appliedExceptions.length === 0) return base;
    const named = entry.appliedExceptions
      .map((e) => `${e.rule}${e.condition !== undefined ? `/${e.condition}` : ''}→${e.action}`)
      .join(',');
    return `${base}[exception ${named}]`;
  });
  const detail = parts.length > 0 ? ` (${parts.join(', ')})` : '';
  return `checktest: policy: ${evaluation.disposition}${detail}`;
}

/** Exported for tests/matrix: the ordered action vocabulary. */
export const POLICY_ACTION_ORDER: readonly PolicyAction[] = POLICY_ACTIONS;
