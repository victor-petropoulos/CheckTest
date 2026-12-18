/* ============================================================
 * AD-2 C11 — TDD RED for GAP-PY-1 (custom assertion-helper detection)
 * and GAP-PY-5 (unresolved-call mismatch), plus GAP-PY-2 parity guards.
 *
 * RED tests assert the POST-C12 target behavior (owner rulings 2026-12-02:
 * GAP-PY-1 = count + classify; CT-INT-001 flip at CF-HELPER-001 accepted).
 * Guard tests pin behavior that must hold before and after C12.
 * ============================================================
 */

import { join } from 'path';
import { AnalysisOutput } from '../../../src/core/analysis';
import { collectAnalysis, type SubstrateProbe } from '../../../src/adapters/python/collector';

const FIXTURES = join(__dirname, 'fixtures');

/** Force python3-ast fallback (no native tree-sitter) — substrate equivalence. */
const NO_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    throw new Error(`simulated prebuild miss for ${id}`);
  },
};

/**
 * D-20261217-2 (P5.4 ruling B): the python3-ast fallback cannot establish the
 * mock signal (mockDependentCount omitted), so its per-test evidence carries an
 * UNKNOWN `mock_interception_unverified` record where the native substrate has
 * none. Substrate parity therefore compares everything EXCEPT that fallback-only
 * missing-evidence record, whose own shape is pinned here.
 */
function withoutFallbackMockSignal(output: AnalysisOutput): unknown {
  return (output.tests ?? []).map((scope) => {
    const evidence = { ...scope.evidence };
    delete evidence['mock_interception_unverified'];
    return { ...scope, evidence };
  });
}

function expectFallbackMockSignalUnavailable(output: AnalysisOutput): void {
  for (const scope of output.tests ?? []) {
    const record = scope.evidence['mock_interception_unverified'];
    expect(record).toBeDefined();
    expect(record.availability).toBe('UNKNOWN');
    expect(record.value).toBeUndefined();
  }
}

/* ── GAP-PY-1: Custom assertion-helper detection ───────────────────────────── */

/* C2-map U13 (ad2-rule-evidence-map.md:105) / docs/adapter-capability-matrix.md:19:
   helper-call declaration → assertion_count.value 1, availability KNOWN,
   unclassified_constructs.reasons contains verbatim 'custom assertion helper
   call' (C11-pinned string). RED today: value 0, no unclassified_constructs. */

describe('C11: GAP-PY-1 custom assertion-helper detection', () => {
  it('helper-call: assertion_count.value 2 (call + 1 body assert), KNOWN, verbatim reason present', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_helper.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;

    expect(ac.value).toBe(2);
    expect(ac.availability).toBe('KNOWN');
    expect(ac.unclassified_constructs).toBeDefined();
    expect(ac.unclassified_constructs!.count).toBe(1);
    expect(ac.unclassified_constructs!.reasons).toContain('custom assertion helper call');
    expect(ac.evidenceStrength).toBe('SYNTAX_OBSERVED');
  });

  it('substrate parity: native vs python3-ast fallback emit identical evidence (RED today on reason)', () => {
    const native = collectAnalysis(join(FIXTURES, 'pytest_helper.py'));
    const fallback = collectAnalysis(join(FIXTURES, 'pytest_helper.py'), {
      substrateProbe: NO_NATIVE,
    });
    // Ruling B: fallback adds ONE missing-evidence record (mock signal UNKNOWN).
    expectFallbackMockSignalUnavailable(fallback);
    expect(JSON.stringify(withoutFallbackMockSignal(fallback))).toBe(JSON.stringify(native.tests));
  });
});

/* ---- GAP-PY-1 false-positive guard (pre-pins C13 acceptance) --------------- */
/* Helper name in a string literal / docstring only → value 0 (its own real
   assert counts 1 → guard fixture asserts a real equality too), NO helper
   reason. This test passes today and MUST stay green after C12. */
describe('C11: GAP-PY-1 false-positive guard (string/docstring mention only)', () => {
  it('helper-name mentions are not calls: no unclassified_constructs', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_fp_guard.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;

    expect(ac.value).toBe(1); // its own `assert x == 1` counts
    expect(ac.unclassified_constructs).toBeUndefined();
  });
});

/* ── GAP-PY-5: Unresolved-call mismatch ────────────────────────────────────── */

/* C2-map U14 (ad2-rule-evidence-map.md:106) / docs/adapter-capability-matrix.md:47:
   unresolved call → unestablished_assertion or unclassified_constructs signal
   with a verbatim reason; never fabricated assertion evidence.
   RED today: signal absent, count 0 KNOWN/COMPLETE. */

describe('C11: GAP-PY-5 unresolved-call mismatch', () => {
  it('unresolved call: no fabricated assertion; signal present with reason (RED today)', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_unresolved_call.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;

    expect(ac.value).toBe(0);
    expect(ac).not.toHaveProperty('parametrize_case_count');
    const signal = (ac.unestablished_assertions ?? ac.unclassified_constructs)!;
    expect(signal).toBeDefined();
    expect(signal.count).toBe(1);
    expect(signal.reasons).toContain('unresolved call');
  });

  it('substrate parity: native vs fallback identical for unresolved-call fixture (RED today)', () => {
    const native = collectAnalysis(join(FIXTURES, 'pytest_unresolved_call.py'));
    const fallback = collectAnalysis(join(FIXTURES, 'pytest_unresolved_call.py'), {
      substrateProbe: NO_NATIVE,
    });
    expectFallbackMockSignalUnavailable(fallback);
    expect(JSON.stringify(withoutFallbackMockSignal(fallback))).toBe(JSON.stringify(native.tests));
  });
});

/* ── GAP-PY-2 parity guards (already green via C9 — pin them against C12) ──── */
/* C5 §2/§5 rows (ad2-parsing-evidence-spec.md): non-expandable declarations
   stay count 1 with verbatim reasons and NO parametrize_* keys. These are
   GREEN-not-RED guards that C12 must not regress. */

describe('C11: GAP-PY-2 non-expandable guards (green since C9 — regression guards)', () => {
  const reasonsByTest: Record<string, string> = {
    test_comprehension: 'non-literal parametrize values',
    test_mixed: 'mixed literal/non-literal parametrize values',
    test_indirect: 'indirect=True parametrize',
  };

  it('each non-expandable declaration: no parametrize_* keys, verbatim reason', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_non_literal_param.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(3);
    for (const scope of scopes) {
      const ac = scope.evidence['assertion_count']!;
      expect(ac).not.toHaveProperty('parametrize_case_count');
      expect(ac).not.toHaveProperty('parametrize_cases');
      const expected = reasonsByTest[scope.test.name];
      expect(ac.unclassified_constructs?.reasons).toContain(expected);
    }
  });
});

/* ── GAP-PY-5 unresolved-call local-name denylist guard (C12 remediation) ─── */
/* Local bindings (assignment/for/with-as/except-as/nested def/local import/
   walrus) must not be reported as unresolved calls. Evidence is observed via
   collectAnalysis public path; this pins denylist behavior, not internals. */
describe('C12: GAP-PY-5 local-name denylist guard', () => {
  it('local bindings are not classified as unresolved calls', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_local_denylist.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;
    expect(ac.availability).toBe('KNOWN');
    const reasons = [...(ac.unclassified_constructs?.reasons ?? []), ...(ac.unestablished_assertions?.reasons ?? [])];
    expect(reasons).not.toContain('unresolved call');
  });
});

/* ── P2-17: in-file helper body resolution ──────────────────────────────── */
/* Same-file helper bodies now contribute their direct assert nodes when a
   counted (same-file helper) call appears in a test body. Body asserts are
   SYNTAX_OBSERVED only (never EXECUTION_ESTABLISHED). Cross-file/imported
   helpers stay uncounted; unresolved simple-name calls stay uncounted with
   the unresolved-call signal (GAP-PY-5 above). */
describe('P2-17: in-file helper body resolution', () => {
  it('pytest_helper.py: value 2 (call + 1 body assert), KNOWN, reason verbatim, SYNTAX_OBSERVED', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_helper.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;

    expect(ac.value).toBe(2);
    expect(ac.availability).toBe('KNOWN');
    expect(ac.unclassified_constructs).toBeDefined();
    expect(ac.unclassified_constructs!.count).toBe(1);
    expect(ac.unclassified_constructs!.reasons).toContain('custom assertion helper call');
    expect(ac.evidenceStrength).toBe('SYNTAX_OBSERVED');
  });

  it('pytest_helper_body.py: helper-only value 3 (1 call + 2 body asserts); own-assert test value 4', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_helper_body.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(2);
    expect(scopes[0].evidence['assertion_count']!.value).toBe(3);
    expect(scopes[1].evidence['assertion_count']!.value).toBe(4);
    for (const scope of scopes) {
      const ac = scope.evidence['assertion_count']!;
      expect(ac.unclassified_constructs).toBeDefined();
      expect(ac.unclassified_constructs!.count).toBe(1);
      expect(ac.unclassified_constructs!.reasons).toContain('custom assertion helper call');
      expect(ac.evidenceStrength).toBe('SYNTAX_OBSERVED');
    }
  });

  it('pytest_cross_file.py: imported (cross-file) helper call stays uncounted (value 0, no signals)', () => {
    const output = collectAnalysis(join(FIXTURES, 'pytest_cross_file.py'));
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    const ac = scopes[0].evidence['assertion_count']!;
    expect(ac.value).toBe(0);
    expect(ac.unclassified_constructs).toBeUndefined();
    expect(ac.unestablished_assertions).toBeUndefined();
  });

  it('substrate parity for pytest_helper_body.py (native vs python3-ast fallback)', () => {
    const native = collectAnalysis(join(FIXTURES, 'pytest_helper_body.py'));
    const fallback = collectAnalysis(join(FIXTURES, 'pytest_helper_body.py'), {
      substrateProbe: NO_NATIVE,
    });
    expectFallbackMockSignalUnavailable(fallback);
    expect(JSON.stringify(withoutFallbackMockSignal(fallback))).toBe(JSON.stringify(native.tests));
  });
});
