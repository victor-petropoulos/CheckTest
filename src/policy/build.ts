/**
 * Adapter from existing engine objects (analysis envelope + per-rule runs) to
 * the policy input shape (docs/policy-contract.md §3; ADR-054).
 *
 * Structural inputs so the policy layer imports nothing from core/adapters.
 * Read-only: reads analysis/runs and returns fresh items; nothing is mutated.
 */

import type { PolicyFindingItem, PolicyInput, PolicyRuleOutcome, PolicyRunInput } from './types';

export interface PolicyFindingLike {
  result: string;
  evaluation?: {
    limitations?: readonly { kind?: string | null }[];
  };
}

export interface PolicyEvaluationLike {
  status: string;
  finding: PolicyFindingLike | null;
}

export interface PolicyTestEvaluationLike extends PolicyEvaluationLike {
  test?: { id?: string } | null;
}

export interface PolicyRuleRunLike {
  rule: { id: string; file_level_only?: boolean };
  evaluation: PolicyEvaluationLike;
  scopes: readonly PolicyTestEvaluationLike[];
}

export interface PolicyAnalysisLike {
  analysis: { status: string; completeness: string };
  tests?: readonly { test: { id?: string }; analysis: { status: string } }[];
}

const RULE_OUTCOMES: readonly PolicyRuleOutcome[] = ['PASS', 'FAIL', 'INDETERMINATE', 'N/A'];

function isRuleOutcome(value: string): value is PolicyRuleOutcome {
  return (RULE_OUTCOMES as readonly string[]).includes(value);
}

function hasUnsupportedLimitation(finding: PolicyFindingLike): boolean {
  return (finding.evaluation?.limitations ?? []).some((l) => l.kind === 'unsupported');
}

function toFindingItem(
  ruleId: string,
  finding: PolicyFindingLike,
  unsupportedCapability: boolean,
): PolicyFindingItem | undefined {
  if (!isRuleOutcome(finding.result)) return undefined;
  return {
    ruleId,
    outcome: finding.result,
    ...(unsupportedCapability ? { unsupportedCapability: true } : {}),
  };
}

/**
 * Build the policy input from the engine outputs.
 *
 * Classification of unsupported capability (§3): the file-level analysis status
 * is UNSUPPORTED, the scope's analysis status is UNSUPPORTED, or the finding's
 * evaluation carries an `unsupported` limitation. No baseline comparison is
 * attached here — without a comparison category, FAIL items classify as
 * `existing_failures` (no fabricated "new"; §3 rule 2).
 */
export function buildPolicyInput(analysis: PolicyAnalysisLike, runs: readonly PolicyRuleRunLike[]): PolicyInput {
  const fileUnsupported = analysis.analysis.status === 'UNSUPPORTED';
  const scopeStatusByTestId = new Map<string, string>();
  for (const scope of analysis.tests ?? []) {
    if (scope.test.id !== undefined) scopeStatusByTestId.set(scope.test.id, scope.analysis.status);
  }

  const findings: PolicyFindingItem[] = [];
  let producedVerdict = false;
  for (const run of runs) {
    if (run.rule.file_level_only === true) {
      if (run.evaluation.status === 'EVALUATED' && run.evaluation.finding !== null) {
        producedVerdict = true;
        const unsupported = fileUnsupported || hasUnsupportedLimitation(run.evaluation.finding);
        const item = toFindingItem(run.rule.id, run.evaluation.finding, unsupported);
        if (item !== undefined) findings.push(item);
      }
      continue;
    }
    for (const scope of run.scopes) {
      if (scope.status !== 'EVALUATED' || scope.finding === null) continue;
      producedVerdict = true;
      const testId = scope.test?.id;
      const scopeStatus = testId === undefined ? undefined : scopeStatusByTestId.get(testId);
      const unsupported = fileUnsupported || scopeStatus === 'UNSUPPORTED' || hasUnsupportedLimitation(scope.finding);
      const item = toFindingItem(run.rule.id, scope.finding, unsupported);
      if (item !== undefined) findings.push(item);
    }
  }

  const run: PolicyRunInput = {
    completeness: analysis.analysis.completeness as PolicyRunInput['completeness'],
    analysisStatus: analysis.analysis.status as PolicyRunInput['analysisStatus'],
    producedVerdict,
  };
  return { findings, run };
}
