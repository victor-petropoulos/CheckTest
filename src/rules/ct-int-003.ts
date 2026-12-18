/**
 * CT-INT-003 — unestablished-assertion reporting (docs/rules/ct-int-003-proposal.md).
 *
 * The collector already records, per declaration, recognized assertions whose
 * execution the static shape cannot establish: callbacks, nested blocks
 * (if/loop/try/switch), and statements after an unconditional return/throw.
 * Unit A exposes that list as the additive `unestablished_assertions` field on
 * the per-declaration evidence record. This rule is the reader that turns the
 * field into a verdict.
 *
 * The verdict is rule-local because the engine's numeric step 7 thresholds a
 * single higher-is-better count, while this rule reads an absent-or-object
 * field and must list the collector's reasons verbatim. Unit B1 gives
 * RuleMetadata an optional `local_decision` hook; guards 0-6 remain the shared
 * engine guards, and only step 7 is replaced. CT-INT-001 declares no hook, so
 * its numeric path is untouched.
 *
 * Explicit non-claim (proposal §1): an unestablished assertion is not proof
 * that it never runs. The collector's reasons say only that static shape does
 * not establish execution; there is no dataflow, branch-condition or loop-trip
 * analysis here.
 */

import { TestType } from '../core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleLocalDecision, RuleMetadata, RuleStatus } from '../core/rule';

/**
 * ADR-048 (plan D task 7) — the D1 loop-candidate supply marker.
 *
 * The TypeScript (`src/adapters/typescript/collector.ts`) and Python
 * (`src/adapters/python/support.ts`) recognisers emit this substring — verbatim
 * and identically in both languages — as the unestablished reason for a loop
 * whose iterable has a static non-empty proof and whose in-loop expect was
 * recognised. Its presence is the "in-loop expect recognised" half of the Q3
 * require-both rule (`establishment = valid proof AND in-loop expect recognised`).
 * Core consumes it as a language-agnostic contract substring, so no per-language
 * code lives in the consumer (ADR-048 §6).
 */
const LOOP_CANDIDATE_MARKER = 'candidate supplied for execution-proof adjudication';

/** The unestablished signal's count and reasons (absent-safe). */
function readUnestablishedSignal(record: EvidenceRecord): { count: number; reasons: string[] } {
  const unestablished = record.unestablished_assertions;
  return { count: unestablished?.count ?? 0, reasons: unestablished?.reasons ?? [] };
}

/** A negative verdict still needs decidable evidence: KNOWN + finite integer count >= 0. */
function isDecidableSignal(record: EvidenceRecord, count: number): boolean {
  return record.availability === Availability.KNOWN && Number.isInteger(count) && count >= 0;
}

/** Q3 require-both: every reason is a D1 loop-candidate reason. */
function allReasonsAreLoopCandidates(reasons: readonly string[]): boolean {
  return reasons.length > 0 && reasons.every((r) => r.includes(LOOP_CANDIDATE_MARKER));
}

/** ADR-048 §4 admissibility: KNOWN, EXTERNAL provenance, per-test-run attested. */
function isExternalRunProof(proof: EvidenceRecord): boolean {
  return (
    proof.availability === Availability.KNOWN && proof.provenance === Provenance.EXTERNAL && proof.per_test_run === true
  );
}

/**
 * Plan D.1 (K1) — DIRECT-tier static-size proof: KNOWN, DIRECT provenance, and
 * the `direct-static-size` source tier emitted by the collectors' identifier/
 * member size recognizers. The sibling in-loop expect is enforced separately by
 * the require-both gate, for both tiers.
 */
function isDirectStaticProof(proof: EvidenceRecord): boolean {
  return (
    proof.availability === Availability.KNOWN &&
    proof.provenance === Provenance.DIRECT &&
    proof.source_tier === 'direct-static-size'
  );
}

/** Admissible proof: an EXTERNAL per-test-run proof OR a DIRECT static-size proof. */
function isAdmissibleProof(proof: EvidenceRecord): boolean {
  return isExternalRunProof(proof) || isDirectStaticProof(proof);
}

function countZeroVerdict(record: EvidenceRecord, count: number): RuleLocalDecision {
  return {
    result: RuleResult.PASS,
    reason: `${CT_INT_003.id}: unestablished_assertions=${count}`,
    location: record.location,
    reason_code: 'NO_UNESTABLISHED_ASSERTIONS',
    sufficiency: 'SUFFICIENT',
  };
}

/**
 * Absent-signal verdict (ADR-050 hook-invocation path): the engine delivers the
 * EXISTING assertion_count record when the unestablished_assertion signal
 * record is absent from the envelope. That record carries no
 * unestablished_assertions field, so the signal is absent — refuse to guess
 * (INDETERMINATE) instead of fabricating a count-0 PASS.
 */
function absentSignalVerdict(record: EvidenceRecord): RuleLocalDecision {
  return {
    result: RuleResult.INDETERMINATE,
    reason: `${CT_INT_003.id}: required evidence absent — required evidence 'unestablished_assertion' is absent from the analysis envelope`,
    location: record.location,
    reason_code: 'REQUIRED_EVIDENCE_MISSING',
    sufficiency: 'INSUFFICIENT',
  };
}

function undecidableSignalVerdict(record: EvidenceRecord, count: number): RuleLocalDecision {
  return {
    result: RuleResult.INDETERMINATE,
    reason: `${CT_INT_003.id}: unestablished_assertions=${count} but availability is ${record.availability} — an undecidable signal cannot prove this verdict`,
    location: record.location,
    reason_code: 'EVIDENCE_UNAVAILABLE',
    sufficiency: 'INSUFFICIENT',
  };
}

function proofNotAdmissibleVerdict(proof: EvidenceRecord, record: EvidenceRecord): RuleLocalDecision {
  const why = proof.reason !== undefined ? ` — ${proof.reason}` : '';
  return {
    result: RuleResult.INDETERMINATE,
    reason: `${CT_INT_003.id}: execution_proof present but not admissible (availability ${proof.availability}, provenance ${proof.provenance})${why}`,
    location: record.location,
    reason_code: 'EXECUTION_PROOF_NOT_ADMISSIBLE',
    sufficiency: 'INSUFFICIENT',
  };
}

function executionProofPassVerdict(proof: EvidenceRecord, count: number, record: EvidenceRecord): RuleLocalDecision {
  const rev = proof.source_revision !== undefined ? `, revision ${proof.source_revision}` : '';
  return {
    result: RuleResult.PASS,
    reason: `${CT_INT_003.id}: ${count} unestablished assertion(s) established by execution_proof (provenance ${proof.provenance}, source ${proof.source}${rev})`,
    location: record.location,
    reason_code: 'EXECUTION_PROOF_ESTABLISHED',
    sufficiency: 'SUFFICIENT',
  };
}

function legacyFailVerdict(record: EvidenceRecord, count: number, reasons: readonly string[]): RuleLocalDecision {
  // The field is additive and optional: a caller can hand-build a record whose
  // count is positive without the reasons list. FAIL still stands on the
  // count; the reason names that the collector supplied no detail.
  const detail = reasons.length > 0 ? reasons.join('; ') : 'no collector reason recorded';
  return {
    result: RuleResult.FAIL,
    reason: `${CT_INT_003.id}: unestablished_assertions=${count}: ${detail}`,
    location: record.location,
    reason_code: 'UNESTABLISHED_ASSERTIONS_PRESENT',
    sufficiency: 'SUFFICIENT',
  };
}

/** The active execution proof, or undefined when the per-rule kill-switch is OFF (default ON). */
function activeExecutionProof(context: {
  rule?: RuleMetadata;
  evidence?: Record<string, EvidenceRecord>;
}): EvidenceRecord | undefined {
  return context.rule?.execution_proof === false ? undefined : context.evidence?.execution_proof;
}

/**
 * K6 precedence + Q3 require-both: an admissible proof with every unestablished
 * reason a D1 loop candidate establishes the assertions; an inadmissible proof
 * yields INDETERMINATE; anything else returns null (fall through to legacy).
 */
function proofVerdict(
  proof: EvidenceRecord,
  reasons: readonly string[],
  count: number,
  record: EvidenceRecord,
): RuleLocalDecision | null {
  if (!isAdmissibleProof(proof)) {
    return proofNotAdmissibleVerdict(proof, record);
  }
  return allReasonsAreLoopCandidates(reasons) ? executionProofPassVerdict(proof, count, record) : null;
}

/** The engine context doubles as the metric record; prefer the explicit record. */
function scopeRecord(context: EvidenceRecord & { record?: EvidenceRecord }): EvidenceRecord {
  return context.record ?? context;
}

/** Run proof verdict when a proof exists, else null (fall through to legacy). */
function proofDecision(
  proof: EvidenceRecord | undefined,
  reasons: readonly string[],
  count: number,
  record: EvidenceRecord,
): RuleLocalDecision | null {
  return proof === undefined ? null : proofVerdict(proof, reasons, count, record);
}

export const CT_INT_003: RuleMetadata = {
  id: 'CT-INT-003',
  name: 'unestablished-assertions',
  category: 'integrity',
  description:
    'Reports recognized assertions whose execution is not established by the static test-body shape, per declaration.',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  // The field is additive evidence on the assertion_count record; the rule
  // requires that record so the shared completeness/availability/conflict
  // guards still apply before the local verdict.
  required_evidence: ['assertion_count', 'unestablished_assertion'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  evidence_completeness: { unestablished_assertion: 'signal' },
  // Numeric thresholds are inert for this rule: local_decision replaces step 7.
  // They still satisfy the registry's strict ordering contract (pass > fail).
  thresholds_inert: true,
  evaluation: { metric: 'unestablished_assertion', pass_at_least: 1, fail_at_most: 0 },
  severity: 'warning',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  local_decision: (context) => {
    const record = scopeRecord(context);
    // Hook-invocation absent branch (ADR-050): an absent signal record is
    // delivered as the assertion_count record, which has no
    // unestablished_assertions field. Mirror readMockSignal's absent-safe read
    // (ct-int-005.ts), but absence here is not a clean zero — refuse to guess.
    if (record.unestablished_assertions === undefined) {
      return absentSignalVerdict(record);
    }
    const signal = readUnestablishedSignal(record);
    const count = signal.count;
    const reasons = signal.reasons;

    if (count === 0) {
      return countZeroVerdict(record, count);
    }

    // A negative verdict still needs decidable evidence. The signal record's
    // completeness is presence-and-count (ADR-035 amendment 2026-11-18), so
    // the guard checks availability KNOWN + a finite integer count >= 0 instead
    // of the assertion_count coverage rank. The hook is public and can be
    // invoked directly on a record, so it repeats the guard here.
    if (!isDecidableSignal(record, count)) {
      return undecidableSignalVerdict(record, count);
    }

    // ADR-048 (plan D task 7) / Plan D.1 K6: central execution-proof
    // adjudication, EXTERNAL run proof or DIRECT static-size proof, both gated
    // by the require-both marker rule in `proofVerdict`.
    return (
      proofDecision(activeExecutionProof(context), reasons, count, record) ?? legacyFailVerdict(record, count, reasons)
    );
  },
  rationale:
    'A recognized assertion inside a callback, nested block, or after an unconditional halt is not proven to execute by the static test-body shape, so its verification is unestablished (collector.ts:85-89).',
  limitations:
    'Does not claim the assertion never runs: no dataflow, branch-condition, loop-trip or exception-path analysis is performed. Only static shape is reported.',
  docsUrl:
    'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#executability-establishment-rule-a7',
};
