/**
 * CT-INT-005 — mock-interception-unverified reporting (docs/rules/ct-int-005-proposal.md).
 *
 * The collector already records, per declaration, assertions whose mock/interception
 * effectiveness cannot be verified statically: assertions that use `jest.fn()`,
 * `jest.spyOn()`, `pyfakefs`, `monkeypatch`, and other interception constructs. Unit A
 * exposes that list as the additive `mock_interception_unverified` field on the per-declaration
 * evidence record. This rule is the reader that turns the field into a verdict.
 *
 * Semantics (ADR-050):
 *   count = 0/absent  → PASS — nothing unverified.
 *   count > 0         → FAIL, severity warning, with non-claim + remedy text.
 *
 * The non-claim: "this flag does not prove the patch fails" — the flag reports
 * unestablished interception, it never proves interception happened. The remedy:
 * introduce a DI seam or add an interception self-test (Splash 6ad1525 pattern).
 *
 * Kill-switch: `mock_dependency_flag: false` in per-rule config overrides disables
 * the rule (mirrors CT-INT-003's `execution_proof` precedent).
 */

import { TestType } from '../core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleLocalDecision, RuleMetadata, RuleStatus } from '../core/rule';

/** The mocked assertion reason text (from collectors). */
const MOCK_REASON = 'assertion depends on a mock; interception effectiveness cannot be verified statically';

/** Read the mock_interception_unverified signal (count + reasons). */
function readMockSignal(record: EvidenceRecord): { count: number; reasons: string[] } {
  const mock = record.mock_interception_unverified;
  const count = mock?.count ?? 0;
  const reasons = mock?.reasons ?? [];
  return { count, reasons };
}

/** A negative verdict with the non-claim + remedy text (ADR-050 Q4 verbatim). */
function mockFailVerdict(record: EvidenceRecord, count: number, reasons: readonly string[]): RuleLocalDecision {
  const detail = reasons.length > 0 ? reasons.join('; ') : 'no collector reason recorded';
  const reason =
    `${CT_INT_005.id}: mock_interception_unverified=${count}: ${detail}. ` +
    `This flag does not prove the patch fails — introduce a DI seam or add an interception self-test.`;
  return {
    result: RuleResult.FAIL,
    reason,
    location: record.location,
    reason_code: 'MOCK_INTERCEPTION_UNVERIFIED_PRESENT',
    sufficiency: 'SUFFICIENT',
  };
}

/** Check if the mock signal is decidable (KNOWN availability, finite integer count >= 0). */
function isDecidableSignal(record: EvidenceRecord, count: number): boolean {
  return record.availability === Availability.KNOWN && Number.isInteger(count) && count >= 0;
}

/** Kill-switch: return undefined when mock_dependency_flag is false (mirrors activeExecutionProof). */
function activeMockSignal(context: {
  rule?: RuleMetadata;
  evidence?: Record<string, EvidenceRecord>;
}): EvidenceRecord | undefined {
  return context.rule?.mock_dependency_flag === false ? undefined : context.evidence?.mock_interception_unverified;
}

export const CT_INT_005: RuleMetadata = {
  id: 'CT-INT-005',
  name: 'mock-interception-unverified',
  category: 'integrity',
  description:
    'Reports assertions that depend on a mock/interception whose effectiveness cannot be verified statically.',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  required_evidence: ['assertion_count', 'mock_interception_unverified'],
  evidence_completeness: { mock_interception_unverified: 'signal' },
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  thresholds_inert: true,
  evaluation: { metric: 'mock_interception_unverified', pass_at_least: 1, fail_at_most: 0 },
  severity: 'warning',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  local_decision: (context) => {
    const record = context.record ?? context;
    // Kill-switch: activeMockSignal is undefined when mock_dependency_flag is false → count 0 → PASS.
    const active = activeMockSignal(context);
    const signal = active === undefined ? { count: 0, reasons: [] } : readMockSignal(active);
    const count = signal.count;
    const reasons = signal.reasons;

    if (count === 0) {
      return {
        result: RuleResult.PASS,
        reason: `${CT_INT_005.id}: mock_interception_unverified=${count}`,
        location: record.location,
        reason_code: 'NO_MOCK_INTERCEPTION_UNVERIFIED',
        sufficiency: 'SUFFICIENT',
      };
    }

    // Guard: signal must be decidable (KNOWN availability, finite integer count >= 0)
    if (!isDecidableSignal(record, count)) {
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_INT_005.id}: mock_interception_unverified=${count} but availability is ${record.availability} — an undecidable signal cannot prove this verdict`,
        location: record.location,
        reason_code: 'EVIDENCE_UNAVAILABLE',
        sufficiency: 'INSUFFICIENT',
      };
    }

    // Default: FAIL with non-claim + remedy text
    return mockFailVerdict(record, count, reasons);
  },
  rationale:
    'A mock-interception unverified indicates an assertion depends on a mock whose effectiveness cannot be established by static analysis; reporting the signal keeps the verdict honest.',
  limitations:
    'Does not claim the mock patch is wrong or ineffective — this flag reports unestablished interception, which is not proof that interception happened.',
  docsUrl:
    'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#mock-interception-unverified',
  mock_dependency_flag: true, // default ON; `false` in config disables the rule
};
