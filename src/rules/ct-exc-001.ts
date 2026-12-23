/**
 * CT-EXC-001 — broad exception assertion evidence (contract §4.3/§5,
 * docs/rules/ct-exc-001-contract.md; rulings R6/R11).
 *
 * The collector already records, per declaration, the expected exception type
 * on exception-accepting assertions (`toThrow`, `rejects.toThrow`, `pytest.raises`,
 * `assertRaises`) as the additive, present-only `exception_specificity` field on
 * the `assertion_count` record. This rule is the reader that turns the field into
 * a verdict — and ONLY that: it never re-parses source (design principle 1) and
 * never judges a skip's existence.
 *
 * Verdict semantics (contract §5, ruling R6):
 *   PASS   — no broad assertion in the declaration (every exception assertion is
 *            `specific-subclass`, or the declaration has no recognized exception
 *            assertion) and the evidence is present, `KNOWN`, and complete.
 *   FAIL   — at least one broad assertion (`expected: 'omitted'` or
 *            `expected: 'base-class'`) is present AND decidable: `KNOWN`
 *            availability and a `COMPLETE` scan. Each finding names the assertion
 *            location and the expected type (or `omitted`). FAIL reports shape,
 *            not a defect claim.
 *   INDETERMINATE — a `dynamic`/non-literal expectation is present; required
 *            evidence is missing or `UNKNOWN`; coverage is below `COMPLETE`;
 *            evidence records conflict; a form is unsupported; or a declaration
 *            gap suppresses the subject-scope signal (F1 guard).
 *   N/A    — unreachable: applies_to is all five concrete test types, so
 *            engine step 2 never mismatches (CT-DEMO-001 is the N/A witness).
 *
 * Tier-awareness: the hook consults the signal's presence and the per-assertion
 * classification (R6: omitted/base-class = broad, specific-subclass = narrow,
 * dynamic = INDETERMINATE). A single dynamic/non-literal expectation makes the
 * declaration INDETERMINATE even if another assertion in the same declaration is
 * broad (precedence, contract §5.2).
 *
 * shortcut: no static condition evaluator exists in this repo, so every
 * conditional form reaches the hook as condition_evaluable false →
 * INDETERMINATE (support.ts classifyDeclarationState). Upgrade only when a
 * fixture needs literal-condition evaluation (contract §10 case-04).
 */

import { TestType } from '../core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, ExceptionSpecificity } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleLocalDecision, RuleMetadata, RuleStatus } from '../core/rule';

/**
 * Check if any exception specificity is broad (omitted or base-class).
 * Returns the first broad specificity found, or undefined if none.
 */
function findBroadSpecificity(specificities: ExceptionSpecificity[]): ExceptionSpecificity | undefined {
  return specificities.find((s) => s.expected === 'omitted' || s.expected === 'base-class');
}

/**
 * Check if any exception specificity is dynamic (non-literal expectation).
 * Returns true if any is dynamic, false otherwise.
 */
function hasDynamicSpecificity(specificities: ExceptionSpecificity[]): boolean {
  return specificities.some((s) => s.expected === 'dynamic');
}

/**
 * Read the exception_specificity signal from the record (absent-safe).
 * Returns undefined when the field is absent (ordinary declaration with no
 * exception assertions), which is a PASS condition.
 */
function readExceptionSpecificity(record: EvidenceRecord): ExceptionSpecificity[] | undefined {
  return record.exception_specificity;
}

/**
 * A negative verdict still needs decidable evidence: KNOWN + finite integer count >= 0.
 * For CT-EXC-001, we check availability KNOWN and the presence of exception_specificity.
 */
function isDecidableSignal(record: EvidenceRecord, specificities: ExceptionSpecificity[]): boolean {
  return record.availability === Availability.KNOWN && specificities.length > 0;
}

/**
 * PASS verdict: no broad assertion, every exception assertion is specific-subclass,
 * or the declaration has no recognized exception assertion.
 */
function passVerdict(record: EvidenceRecord): RuleLocalDecision {
  return {
    result: RuleResult.PASS,
    reason: `${CT_EXC_001.id}: no broad exception assertion — all exception assertions are specific-subclass or absent`,
    location: record.location,
    reason_code: 'NO_BROAD_EXCEPTION',
    sufficiency: 'SUFFICIENT',
  };
}

/**
 * FAIL verdict: at least one broad assertion is present.
 * Reports the first broad assertion found, with its location.
 */
function failVerdict(record: EvidenceRecord, specificity: ExceptionSpecificity): RuleLocalDecision {
  const expectedType =
    specificity.expected_type ?? (specificity.expected === 'omitted' ? 'omitted' : specificity.expected);
  const classification = specificity.expected === 'omitted' ? 'omitted' : specificity.expected;
  return {
    result: RuleResult.FAIL,
    reason: `${CT_EXC_001.id}: broad exception assertion (${classification}) — expected ${expectedType} at ${specificity.form}`,
    location: specificity.location ?? record.location,
    reason_code: 'EXC_BROAD',
    sufficiency: 'SUFFICIENT',
    severity: 'warning',
  };
}

/**
 * INDETERMINATE verdict: dynamic expectation or undecidable evidence.
 */
function indeterminateVerdict(record: EvidenceRecord, reason: string): RuleLocalDecision {
  return {
    result: RuleResult.INDETERMINATE,
    reason: `${CT_EXC_001.id}: ${reason}`,
    location: record.location,
    reason_code: 'EXC_DYNAMIC',
    sufficiency: 'INSUFFICIENT',
  };
}

/**
 * Absent-signal verdict: the exception_specificity signal is absent from the
 * per-declaration record. This means the declaration has no recognized exception
 * assertions, which is a PASS condition.
 */
function absentSignalVerdict(record: EvidenceRecord): RuleLocalDecision {
  return {
    result: RuleResult.PASS,
    reason: `${CT_EXC_001.id}: no exception_specificity — declaration has no recognized exception assertion`,
    location: record.location,
    reason_code: 'EXC_NONE',
    sufficiency: 'SUFFICIENT',
  };
}

export const CT_EXC_001: RuleMetadata = {
  id: 'CT-EXC-001',
  name: 'broad-exception-assertion',
  category: 'integrity',
  description:
    'Reports overly broad exception assertions where the expected exception type is omitted or a base class (Error/Exception/BaseException), per declaration.',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  // exception_specificity is additive evidence on the assertion_count record (R9);
  // requiring that record keeps the shared completeness/availability/conflict
  // guards in force.
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  // Numeric thresholds are inert for this rule: local_decision replaces step 7.
  // They still satisfy the registry's strict ordering contract (pass > fail).
  thresholds_inert: true,
  evaluation: { metric: 'assertion_count', pass_at_least: 0, fail_at_most: -1 },
  severity: 'warning',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  local_decision: (context) => {
    const record = context.record ?? context;

    // Hook-invocation absent branch: an absent signal record is
    // delivered as the assertion_count record, which has no
    // exception_specificity field. That record means no exception
    // assertions were captured → PASS.
    const specificities = readExceptionSpecificity(record);
    if (specificities === undefined) {
      return absentSignalVerdict(record);
    }

    // Precedence (contract §5.2): a single dynamic/non-literal expectation
    // makes the declaration INDETERMINATE even if another assertion in the
    // same declaration is broad.
    if (hasDynamicSpecificity(specificities)) {
      return indeterminateVerdict(record, 'dynamic exception expectation present — cannot determine broadness');
    }

    // Check for broad assertions (omitted or base-class).
    const broad = findBroadSpecificity(specificities);
    if (broad !== undefined) {
      return failVerdict(record, broad);
    }

    // All exception assertions are specific-subclass → PASS.
    return passVerdict(record);
  },
  rationale:
    'A broad exception assertion (omitted expectation or base class) is a code smell that may mask bugs; the finding reports shape, not a defect claim.',
  limitations:
    'Does not claim the assertion is wrong: only reports the declared expectation. String and regexp expectations are out of scope for broadness. Dynamic expectations (variables) are INDETERMINATE. A PARTIAL/UNKNOWN assertion_count record is rejected at engine guard 4/5 before this hook.',
  docsUrl: 'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/rules/ct-exc-001-contract.md',
};
