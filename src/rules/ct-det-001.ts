/**
 * CT-DET-001 — nondeterminism source signals (docs/rules/ct-det-001-contract.md;
 * ADR-056; design spec §4.2; rulings R4/R5/R10).
 *
 * The collector records, per declaration, the narrow static signal set as the
 * additive, present-only `nondeterminism_signal` field on the `assertion_count`
 * record (contract §2; collectNondeterminismSignals in
 * src/adapters/typescript/collector.ts). This rule is the reader that turns
 * those signals into a verdict — it never re-parses source and never claims
 * runtime flakiness.
 *
 * Tier-aware verdict semantics (contract §3.2, R4/R5/R10):
 *   PASS   — no signal, only EXEMPT high-confidence records (constant seed /
 *            fake timers visible in the same test, §2.2), or informational-only
 *            observations (timing waits, evidenced environment dependencies).
 *            Meaning: no non-exempt high-confidence source signal was observed
 *            — not "the test is deterministic".
 *   FAIL   — at least one HIGH-CONFIDENCE signal present, not exempt, and
 *            decidable. The reason carries the non-claim verbatim: a source
 *            signal is never proof of flakiness (roadmap WP-RULE-02).
 *   INDETERMINATE — an exemption that could not be decided statically
 *            (exemption_decidable false, §2.2 — recorded, never dropped), or
 *            any centralized guard: coverage below COMPLETE, availability not
 *            KNOWN, record conflict, absent metric, UNKNOWN test type. Engine
 *            guards 4/5 reject a gapped record BEFORE this hook, so an
 *            incomplete scan can never buy FAIL (contract §3.4).
 *   N/A    — unreachable (gap (b) disposition, recorded in the task notes):
 *            applies_to is all five concrete types so engine step 2 never
 *            mismatches, and a supplied-empty tests collection yields ZERO
 *            evaluations (evaluation.ts:348-353) — no "no declaration" scope
 *            reaches the rule. CT-DEMO-001 remains the N/A witness.
 *
 * Informational tier (R5) is an OBSERVATION: severity info, never a FAIL —
 * only the high-confidence tier can reach FAIL (R10: one rule, two severities).
 *
 * shortcut: recognition is a straight-line syntactic signal set with no
 * dataflow or runtime evidence (contract §10 known ceiling). Upgrade only with
 * new collector evidence and a contract revision.
 */

import { TestType } from '../core/analysis';
import { CollectionStatus, NondeterminismSignal } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleMetadata, RuleStatus } from '../core/rule';

export const CT_DET_001: RuleMetadata = {
  id: 'CT-DET-001',
  name: 'nondeterminism-source-signals',
  category: 'integrity',
  description:
    'Reports narrow static source signals that can introduce nondeterminism: unseeded randomness and wall-clock reads (warning), timing waits and evidenced environment dependencies (informational). A source signal is never proof of flakiness.',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  // nondeterminism_signal is additive evidence on the assertion_count record (R9);
  // requiring that record keeps the shared completeness/availability/conflict
  // guards in force.
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  // Numeric thresholds are inert: local_decision replaces step 7. fail_at_most
  // is -1 so even the numeric path could never FAIL; the registry only requires
  // pass_at_least > fail_at_most.
  thresholds_inert: true,
  evaluation: { metric: 'assertion_count', pass_at_least: 0, fail_at_most: -1 },
  severity: 'warning',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  local_decision: (context) => {
    const record = context.record ?? context;
    const signals = record.nondeterminism_signal;

    // Present-only field: no signal observed → ordinary declaration. Never a
    // FAIL, never a flakiness claim (contract §3.2 PASS row).
    if (signals === undefined || signals.length === 0) {
      return {
        result: RuleResult.PASS,
        reason: `${CT_DET_001.id}: no high-confidence nondeterminism signal recorded`,
        location: record.location,
        reason_code: 'NONDET_NO_SIGNAL',
        sufficiency: 'SUFFICIENT',
      };
    }

    // §2.2/§3.2: an exemption that could not be decided statically is recorded
    // (never silently dropped) and settles the declaration INDETERMINATE —
    // uncertainty dominates a sibling clean signal too.
    const undecided = signals.find(
      (signal: NondeterminismSignal) => signal.tier === 'high-confidence' && !signal.exemption_decidable,
    );
    if (undecided !== undefined) {
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_DET_001.id}: exemption undecidable for ${undecided.signal_kind} (${undecided.api})${
          undecided.exemption_reason === undefined ? '' : ` — ${undecided.exemption_reason}`
        }`,
        location: undecided.location ?? record.location,
        reason_code: 'NONDET_EXEMPTION_UNDECIDABLE',
        sufficiency: 'INSUFFICIENT',
      };
    }

    // R4: a high-confidence signal present, not exempt, decidable → FAIL.
    // Decidability of the RECORD (availability/coverage) was enforced by the
    // engine guards before this hook (contract §3.4).
    const decisive = signals.find(
      (signal: NondeterminismSignal) => signal.tier === 'high-confidence' && !signal.exempt,
    );
    if (decisive !== undefined) {
      return {
        result: RuleResult.FAIL,
        reason: `${CT_DET_001.id}: nondeterminism signal ${decisive.signal_kind} (${decisive.api})${
          decisive.location === undefined ? '' : ` at line ${decisive.location.line}`
        } — a source signal is never proof of flakiness`,
        location: decisive.location ?? record.location,
        reason_code: 'NONDET_HIGH_CONFIDENCE_SIGNAL',
        sufficiency: 'SUFFICIENT',
        // R10: high-confidence tier carries the RULE's own declared severity.
        severity: CT_DET_001.severity,
      };
    }

    // Every high-confidence record is exempt (constant seed / fake timers,
    // §2.2) — recorded with its reason, never dropped (contract §6 template).
    const exempted = signals.find((signal: NondeterminismSignal) => signal.tier === 'high-confidence');
    if (exempted !== undefined) {
      return {
        result: RuleResult.PASS,
        reason: `${CT_DET_001.id}: ${exempted.signal_kind} (${exempted.api}) exempt — ${
          exempted.exemption_reason ?? 'static exemption applied'
        }`,
        location: exempted.location ?? record.location,
        reason_code: 'NONDET_EXEMPT',
        sufficiency: 'SUFFICIENT',
      };
    }

    // Informational-only observations (R5): PASS at the rule level; the
    // observations are reported, never a FAIL.
    const informational = signals.filter((signal: NondeterminismSignal) => signal.tier === 'informational');
    return {
      result: RuleResult.PASS,
      reason: `${CT_DET_001.id}: no high-confidence nondeterminism signal recorded — ${informational.length} informational observation(s) reported, never a FAIL (R5)`,
      location: record.location,
      reason_code: 'NONDET_INFORMATIONAL_ONLY',
      sufficiency: 'SUFFICIENT',
      // R10: informational tier is recorded as severity info, never a FAIL (R5).
      severity: 'info',
    };
  },
  rationale:
    'Reporting the specific observable signal, its location and its evidence source keeps source-level suspicion separate from runtime flaky-test reports (roadmap WP-RULE-02 work item 7).',
  limitations:
    'Static signal set only — no runtime observation; a seed set in an enclosing beforeEach may be missed; custom RNG wrappers and non-standard clock APIs are undetected; environment dependencies are reported only when explicitly evidenced. A source signal is never proof of flakiness; severity is advisory metadata, not a CI gate (computeExitCode in src/cli.ts). A PARTIAL/UNKNOWN assertion_count record is rejected at engine guard 4/5 before this rule, so an incomplete scan stays INDETERMINATE.',
  docsUrl: 'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/rules/ct-det-001-contract.md',
};
