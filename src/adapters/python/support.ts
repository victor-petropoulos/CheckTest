/**
 * Python/pytest adapter — supported-syntax surface (Phase 8 task C2).
 *
 * Everything the adapter CLAIMS to recognize is published here as data: the
 * framework allowlist, the assertion form IDs the collector detects, and the
 * provider hints. The collector is the only caller; nothing here evaluates
 * rules.
 *
 * Dependency direction: adapter -> core. This module re-exports one core
 * constant (EVIDENCE_SCOPE_TEST_BODY) as ANALYSIS_SCOPE; it never imports
 * `src/rules`.
 */

import { Availability, DeclarationState, EVIDENCE_SCOPE_TEST_BODY } from '../../core/evidence';

/**
 * Adapter-side alias for EVIDENCE_SCOPE_TEST_BODY (core is single source of truth).
 * Re-exported so adapters speak ANALYSIS_SCOPE without importing the core name, keeping
 * adapter->core dependency direction; value must stay identical to the core constant.
 */
export const ANALYSIS_SCOPE = EVIDENCE_SCOPE_TEST_BODY;

/** SPEC:252 — collector identity published in every evidence record. */
export const ANALYZER_ID = 'python-pytest-adapter';

/** Constant string (plan guardrail: no timestamps in output). */
export const COLLECTOR_VERSION = '0.1.0';

/** The single evidence type this adapter emits. */
export const EVIDENCE_ASSERTION_COUNT = 'assertion_count';
/**
 * ADR-050 — CT-INT-005 mock_interception_unverified evidence signal.
 * Emitted per-declaration when mock/monkeypatch bindings are collected
 * and assertions reference those bindings. Present-only when count > 0.
 */
export const EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED = 'mock_interception_unverified';
/**
 * Plan D (task 4) — per-declaration unestablished-assertion signal record,
 * mirroring the TypeScript adapter's `unestablished_assertion` evidence kind
 * (src/adapters/typescript/support.ts:43). Emitted alongside `assertion_count`
 * when a declaration has ≥1 unestablished assertion, so CT-INT-003 (whose
 * required evidence lists this key) becomes decidable on Python.
 */
export const EVIDENCE_UNESTABLISHED_ASSERTION = 'unestablished_assertion';

/**
 * Capability vocabulary lives in the leaf `./capabilities` (single definition,
 * mirroring the TS adapter's capabilities.ts precedent); these re-exports keep
 * the existing `./support` importers working unchanged.
 */
export { SUPPORTED_ASSERTION_FORMS, SUPPORTED_FRAMEWORKS } from './capabilities';

/**
 * WP3 task 6 (R1/R2) — execution-state classification of the named Python
 * state-modifier decorators, mirroring the TypeScript adapter's
 * classifyDeclarationState (src/adapters/typescript/support.ts). Only exact
 * dotted R1/R2 forms classify (contract docs/rules/ct-int-006-contract.md §9);
 * anything else returns undefined (present-only, no guessing).
 *
 * shortcut: no static condition evaluator exists in this repo, so conditional
 * forms are `conditional-uncertain` with `condition_evaluable: false` while the
 * condition source is preserved verbatim. Upgrade only when a static evaluator
 * lands.
 */
export function classifyPythonDeclarationState(form: string, condition?: string): DeclarationState | undefined {
  const base = { condition_evaluable: false, framework_form: form, availability: Availability.KNOWN } as const;
  switch (form) {
    case 'pytest.mark.skip':
    case 'unittest.skip':
      return { ...base, classification: 'unconditional-skip' };
    case 'pytest.mark.xfail':
    case 'unittest.expectedFailure':
      return { ...base, classification: 'xfail' };
    case 'pytest.mark.skipif':
    case 'unittest.skipIf':
      return condition !== undefined
        ? { ...base, classification: 'conditional-uncertain', condition }
        : { ...base, classification: 'conditional-uncertain' };
    default:
      return undefined;
  }
}

/**
 * ADR-033 — declared but unconsumed provider hints: analysis tooling the
 * adapter could consult. No collector code path reads this yet; publishing it
 * keeps the capability surface honest while support lands task by task.
 */
export const PROVIDER_HINTS: readonly string[] = ['coverage-py', 'pytest-cov', 'mutmut'];

/**
 * Gap reasons — why evidence is UNKNOWN / PARTIAL. Reason substrings are
 * pinned by tests/adapters/python/collector.test.ts (C1); changing them means
 * changing the tests.
 */

/** C1: hypothesis `@given` (and any other unrecognized assertion shape). */
export const UNSUPPORTED_FORM_GAP = 'unsupported-form';

/** C1: no mutation tooling report was passed to the collector. */
export const NO_MUTATION_REPORT = 'no mutation report supplied';

/** Coverage provider named without a parseable report file. */
export const UNPARSEABLE_REPORT_GAP = 'unparseable-coverage-report';

/** AD-2 C5 §5: parametrize value(s) not statically literal-resolvable. */
export const NON_LITERAL_PARAMETRIZE = 'non-literal parametrize values';

/** AD-2 C5 §5: parametrize indirect=True (fixture-bound, not enumerable statically). */
export const INDIRECT_PARAMETRIZE = 'indirect=True parametrize';

/** AD-2 C5 §5: fixture-provided arg without conftest resolution (static limit). */
export const FIXTURE_ARG_PARAMETRIZE = 'fixture-provided parametrize arg';

/** AD-2 C5 §5: mixed literal/non-literal parametrize values (whole-decl non-literal). */
export const MIXED_PARAMETRIZE = 'mixed literal/non-literal parametrize values';

/** AD-2 C12: same-file custom assertion helper call (counted + classified). */
export const CUSTOM_HELPER_REASON = 'custom assertion helper call';

/** AD-2 C12: unresolved call in test body (classified, not fabricated as assertion). */
export const UNRESOLVED_CALL_REASON = 'unresolved call';

/**
 * Plan D (task 4) — unestablished-assertion reason vocabulary. These mirror the
 * TypeScript adapter's reasons verbatim where the semantics match (an assertion
 * inside a nested block / a callback), so the two adapters speak one vocabulary;
 * adapter->core only, so the literals are duplicated here (no cross-adapter
 * import). `executability cannot be established statically`, never `never runs`.
 */
export const REASON_NESTED_BLOCK =
  'assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically';
export const REASON_CALLBACK = 'assertion is inside a callback; callback execution cannot be established statically';
/** Plan D (task 6) — D1 loop-candidate supply reason (mirrors the TS adapter). */
export const REASON_LOOP_CANDIDATE =
  'assertion is inside a loop with a statically non-empty iterable; execution cannot be established without run proof (candidate supplied for execution-proof adjudication)';

/**
 * Why a collected piece of evidence is not KNOWN, mirroring the TS adapter's
 * gap-reason pattern: every gap has a single canonical reason string the
 * collector publishes verbatim, never composed ad hoc at call sites.
 */
export function gapReason(kind: 'unsupported-form' | 'no-mutation-report' | 'unparseable-report'): string {
  switch (kind) {
    case 'unsupported-form':
      return UNSUPPORTED_FORM_GAP;
    case 'no-mutation-report':
      return NO_MUTATION_REPORT;
    default:
      return UNPARSEABLE_REPORT_GAP;
  }
}
