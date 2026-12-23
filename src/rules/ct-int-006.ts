/**
 * CT-INT-006 — declaration-state classification (docs/rules/ct-int-006-contract.md;
 * ADR-055; design spec §4.1.1/§4.1.5).
 *
 * The collector already records, per declaration, the execution-state
 * classification of recognized state modifiers as the additive, present-only
 * `declaration_state` field on the `assertion_count` record (contract §3;
 * classifyDeclarationState in src/adapters/typescript/support.ts). This rule is
 * the reader that turns the field into a verdict — and ONLY that: it never
 * re-parses source (design principle 1) and never judges a skip's existence.
 *
 * Verdict semantics (contract §5, ruling R3):
 *   PASS   — the observed state is internally consistent and directly observed:
 *            unconditional-skip, conditional-skip (condition_evaluable true),
 *            xfail, focused, pending, or none. A skip/focus/pending existence
 *            is NEVER a FAIL (roadmap no-manufactured-negative-evidence rule).
 *            An absent declaration_state is the ordinary declaration → 'none'.
 *   FAIL   — reserved for a WITHIN-DECLARATION classification contradiction:
 *            the framework form and the recorded classification cannot both
 *            hold (the `it.skip(...).only`-style impossible combo). Record-level
 *            conflict is a different mechanism (engine step 6 → INDETERMINATE)
 *            and never merges into FAIL.
 *   INDETERMINATE — conditional-uncertain (condition not statically evaluable;
 *            uncertainty defaults to false), a state whose own availability
 *            tier is not KNOWN, or any centralized guard: coverage below
 *            COMPLETE, record availability not KNOWN, conflict, absent metric,
 *            UNKNOWN test type. The PARTIAL/UNKNOWN record of a gapped
 *            declaration (the assertion-count executability gap, gap (a)) is
 *            rejected at engine guard 4/5 BEFORE this hook, so gapped
 *            declarations stay INDETERMINATE — the hook cannot launder a gap.
 *   N/A    — unreachable: applies_to is all five concrete test types, so engine
 *            step 2 never mismatches (CT-DEMO-001 is the N/A witness).
 *
 * Tier-awareness: the hook consults the state observation's OWN availability
 * (DeclarationState.availability — KNOWN by construction when the collector
 * classified the form, contract §3/gap (a)) before trusting its classification.
 *
 * shortcut: no static condition evaluator exists in this repo, so every
 * conditional form reaches the hook as condition_evaluable false →
 * INDETERMINATE (support.ts classifyDeclarationState). Upgrade only when a
 * fixture needs literal-condition evaluation (contract §10 case-04).
 */

import { TestType } from '../core/analysis';
import { Availability, CollectionStatus, DeclarationState, DeclarationStateClassification } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleMetadata, RuleStatus } from '../core/rule';

/**
 * The classification a framework form implies, or undefined when the form does
 * not map — no guessing for unmapped modifiers (contract §9: `each`, `failing`,
 * `concurrent` and unknown roots stay declaration gaps, never a classification).
 * 'conditional' denotes the conditional family (either conditional verdict).
 */
function impliedClassification(form: string): DeclarationStateClassification | 'conditional' | undefined {
  const leaf = form.split('.').pop() ?? form;
  switch (leaf) {
    case 'it':
    case 'test':
      return 'none';
    case 'skip':
      return 'unconditional-skip';
    case 'only':
      return 'focused';
    case 'todo':
      return 'pending';
    case 'xfail':
    case 'expectedFailure':
      return 'xfail';
    case 'skipIf':
    case 'runIf':
    case 'skipif':
    case 'conditional':
      return 'conditional';
    default:
      return undefined;
  }
}

/**
 * Within-declaration contradiction (contract §5): the form that produced the
 * state implies a classification the recorded classification cannot co-hold
 * with. Returns the human-readable contradiction, or null when consistent (or
 * when the form is unmapped — then there is nothing to contradict against).
 */
function contradictionOf(state: DeclarationState): string | null {
  const implied = impliedClassification(state.framework_form);
  if (implied === undefined) {
    return null;
  }
  const stated = state.classification;
  const statedConditional = stated === 'conditional-skip' || stated === 'conditional-uncertain';
  const impliedConditional = implied === 'conditional';
  const consistent = statedConditional ? impliedConditional : implied === stated;
  if (consistent) {
    return null;
  }
  return `framework form '${state.framework_form}' implies '${implied}' but the recorded classification is '${stated}'`;
}

export const CT_INT_006: RuleMetadata = {
  id: 'CT-INT-006',
  name: 'declaration-state-classification',
  category: 'integrity',
  description:
    "Classifies, per test declaration, the declaration's execution state (unconditional-skip, conditional-skip, xfail, focused, pending, conditional-uncertain, or none) from collector evidence. Findings record the classification, not a skip-is-bad verdict; FAIL only for a within-declaration classification contradiction (R3).",
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  // declaration_state is additive evidence on the assertion_count record (R9);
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
    const state = record.declaration_state;

    // Present-only field: no recognized state modifier → ordinary declaration,
    // classified 'none' (contract §6). Never a FAIL, never a gap laundering.
    if (state === undefined) {
      return {
        result: RuleResult.PASS,
        reason: `${CT_INT_006.id}: no declaration_state — ordinary declaration (classification 'none')`,
        location: record.location,
        reason_code: 'DECLARATION_STATE_NONE',
        sufficiency: 'SUFFICIENT',
      };
    }

    // Tier-aware: the state observation carries its own availability (contract
    // §3 / gap (a)); a state that was not directly observed cannot decide.
    if (state.availability !== Availability.KNOWN) {
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_INT_006.id}: declaration_state availability is ${state.availability} for '${state.framework_form}' — classification not directly observed`,
        location: record.location,
        reason_code: 'DECLARATION_STATE_NOT_OBSERVED',
        sufficiency: 'INSUFFICIENT',
      };
    }

    const contradiction = contradictionOf(state);
    if (contradiction !== null) {
      return {
        result: RuleResult.FAIL,
        reason: `${CT_INT_006.id}: within-declaration classification contradiction — ${contradiction}`,
        location: record.location,
        reason_code: 'DECLARATION_STATE_CONTRADICTION',
        sufficiency: 'SUFFICIENT',
      };
    }

    // Conditional uncertainty: no static evaluator exists, so an unevaluable
    // condition stays uncertain → INDETERMINATE (R3; contract §5). A
    // conditional-skip whose condition was never evaluated is uncertain too —
    // uncertainty defaults to condition_evaluable false (contract §3).
    if (
      state.classification === 'conditional-uncertain' ||
      (state.classification === 'conditional-skip' && !state.condition_evaluable)
    ) {
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_INT_006.id}: conditional declaration '${state.framework_form}' — condition not statically evaluable (${state.condition ?? 'no condition recorded'}); runtime skip evaluation is out of scope (R3)`,
        location: record.location,
        reason_code: 'DECLARATION_STATE_CONDITIONAL_UNCERTAIN',
        sufficiency: 'SUFFICIENT',
      };
    }

    return {
      result: RuleResult.PASS,
      reason: `${CT_INT_006.id}: declaration_state '${state.classification}' (${state.framework_form}) is internally consistent — classification reported, not a runtime claim`,
      location: record.location,
      reason_code: 'DECLARATION_STATE_CONSISTENT',
      sufficiency: 'SUFFICIENT',
    };
  },
  rationale:
    'Makes the reason the assertion rules stay INDETERMINATE on skipped/modifier declarations first-class instead of folding every gap into a generic disabled state; coexists with CT-INT-001 and CT-INT-003 without changing either (contract §8).',
  limitations:
    'No runtime skip evaluation: a condition that cannot be evaluated statically stays conditional-uncertain → INDETERMINATE (R3). TypeScript recognizes only the forms classifyTestDeclaration already knows; unmapped modifiers (each, failing, concurrent) stay declaration gaps. A skipped, focused, pending or xfail declaration is never a FAIL by its existence — FAIL is reserved for within-declaration classification contradictions. A PARTIAL/UNKNOWN assertion_count record (the assertion-count executability gap) is rejected at engine guard 4/5 before this rule, so gapped declarations stay INDETERMINATE today.',
  docsUrl: 'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/rules/ct-int-006-contract.md',
};
