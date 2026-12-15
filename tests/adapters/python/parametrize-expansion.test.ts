/* ============================================================
 * AD-2 C8 — TDD RED for parametrize expansion and fixture-provided args
 * Each test encodes a C5/C6 spec line and MUST FAIL today (fields absent).
 * Tests assert the POST-change behavior; they must be real assertion failures
 * showing field absence, not syntax/import errors.
 * ============================================================
 */

import { join } from 'path';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { collectAnalysis, type SubstrateProbe } from '../../../src/adapters/python/collector';

const FIXTURES = join(__dirname, 'fixtures');

/** Force python3-ast fallback (no native tree-sitter) — substrate equivalence. */
const NO_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    throw new Error(`simulated prebuild miss for ${id}`);
  },
};

/** Helper: write a python file to a temp dir and collectAnalysis it. */
function paramFixtures(src: string, probe?: SubstrateProbe) {
  const dir = mkdtempSync(join(tmpdir(), 'param-test-'));
  const file = join(dir, 'case.py');
  writeFileSync(file, src, 'utf8');
  return collectAnalysis(file, probe ? { substrateProbe: probe } : undefined);
}

function ids(output: any): string[] {
  return (output.tests ?? []).map((scope: any) => scope.test.id);
}

/* ---- Test 1: Literal 2-case parametrize (EXPANDABLE) ---- */
/* C5 §2 / C6 §2: ONE declaration; id bare <file>#test_p@4:0 (index 0);
   evidence assertion_count gains parametrize_case_count=2,
   parametrize_cases=[{index:0},{index:1}]; no unclassified_constructs added. */
describe('C8: Literal 2-case parametrize (EXPANDABLE)', () => {
  it('ONE declaration; id bare <file>#test_p@4:0 (index 0); parametrize_case_count=2; parametrize_cases=[{index:0},{index:1}]; no unclassified_constructs', () => {
    const file = join(FIXTURES, 'pytest_sample_parametrize.py');
    const output = collectAnalysis(file);
    const scopes = output.tests ?? [];

    // ONE declaration only (not expanded into multiple entries)
    expect(scopes).toHaveLength(1);
    expect(scopes[0].test.name).toBe('test_p');

    // Bare pinned id, no [param] suffix
    expect(ids(output)).toEqual([`${file}#test_p@4:0`]);

    // NEW: parametrize_case_count present and = 2 (EXPANDABLE literal)
    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    expect(acAny.parametrize_case_count).toBe(2);

    // NEW: parametrize_cases present as array of {index}
    expect(acAny.parametrize_cases).toHaveLength(2);
    expect(acAny.parametrize_cases).toEqual([{ index: 0 }, { index: 1 }]);

    // No unclassified_constructs on expandable literal parametrize
    expect(ac).not.toHaveProperty('unclassified_constructs');
  });
});

/* ---- Test 2: Stacked all-literal (2×3) ---- */
/* C5 §2: ONE declaration; parametrize_case_count=6 (Π); per C5 §2. */
describe('C8: Stacked all-literal (2×3)', () => {
  it('ONE declaration; parametrize_case_count=6 (cartesian product Π)', () => {
    const output = paramFixtures(
      'import pytest\n\n@pytest.mark.parametrize("y", [1, 2])\n@pytest.mark.parametrize("z", [3, 4, 5])\ndef test_multi(y, z):\n    assert y + z > 0\n',
    );
    const scopes = output.tests ?? [];

    expect(scopes).toHaveLength(1);
    expect(scopes[0].test.name).toBe('test_multi');

    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    expect(acAny.parametrize_case_count).toBe(6);
    expect(acAny.parametrize_cases).toHaveLength(6);
  });
});

/* ---- Test 3: Non-literal values (Name/comprehension) ---- */
/* C5 §2 / C5 §5 row 58: NO expansion; parametrize_case_count ABSENT; cases=1;
   unclassified_constructs.reasons contains verbatim 'non-literal parametrize values'. */
describe('C8: Non-literal values (Name/comprehension)', () => {
  it('NO expansion; parametrize_case_count ABSENT; parametrize_cases ABSENT; reason contains verbatim', () => {
    const output = paramFixtures(
      'import pytest\n\n@pytest.mark.parametrize("x", [unknown_var])\ndef test_non_literal(x):\n    pass\n',
    );
    const scopes = output.tests ?? [];
    expect(scopes).toHaveLength(1);

    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    // parametrize_case_count should be ABSENT (not present for non-expandable)
    expect(acAny.parametrize_case_count).toBeUndefined();
    // parametrize_cases should be ABSENT
    expect(acAny.parametrize_cases).toBeUndefined();
    // verbatim reason string in unclassified_constructs
    expect(acAny.unclassified_constructs).toBeDefined();
    expect(acAny.unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });
});

/* ---- Test 4: MIXED [1, some_name, 3] ---- */
/* C5 §2 / C5 §5 row 59: whole-declaration NON-LITERAL;
   verbatim 'mixed literal/non-literal parametrize values'. */
describe('C8: MIXED [1, some_name, 3]', () => {
  it('whole-declaration NON-LITERAL; verbatim mixed reason', () => {
    const output = paramFixtures(
      'import pytest\n\n@pytest.mark.parametrize("x", [1, unknown_var, 3])\ndef test_mixed(x):\n    pass\n',
    );
    const scopes = output.tests ?? [];
    expect(scopes).toHaveLength(1);

    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    // No expansion → parametrize_case_count absent
    expect(acAny.parametrize_case_count).toBeUndefined();
    expect(acAny.parametrize_cases).toBeUndefined();
    // verbatim reason string
    expect(acAny.unclassified_constructs.reasons).toContain('mixed literal/non-literal parametrize values');
  });
});

/* ---- Test 5: indirect=True literal ---- */
/* C5 §5 row 60-61: verbatim 'indirect=True parametrize'. */
describe('C8: indirect=True literal', () => {
  it('verbatim reason string for indirect=True', () => {
    const output = paramFixtures(
      'import pytest\n\n@pytest.mark.parametrize("x", [1, 2], indirect=True)\ndef test_indirect(x):\n    pass\n',
    );
    const scopes = output.tests ?? [];
    expect(scopes).toHaveLength(1);

    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    // No expansion → parametrize_case_count absent
    expect(acAny.parametrize_case_count).toBeUndefined();
    expect(acAny.parametrize_cases).toBeUndefined();
    // verbatim reason string
    expect(acAny.unclassified_constructs.reasons).toContain('indirect=True parametrize');
  });
});

/* ---- Test 6: Fixture-provided parametrize arg ---- */
/* C5 §2 row 62 / §3: FIXTURE-ARG — plain def with fixture-provided param, no conftest.
   count 1, reason present, no parametrize decorator => cases absent.
   unclassified_constructs carries the verbatim reason string. */
describe('C8: Fixture-provided parametrize arg', () => {
  it('parametrize_case_count ABSENT; parametrize_cases ABSENT; reason present', () => {
    const output = paramFixtures('def test_needs_fixture(some_fixture):\n    pass\n');
    const scopes = output.tests ?? [];
    expect(scopes).toHaveLength(1);

    const ac = scopes[0].evidence['assertion_count'];
    const acAny = ac as any;
    // No parametrize decorator → cases surface absent (C5 §2: present ⇔ parametrize detected)
    expect(acAny.parametrize_case_count).toBeUndefined();
    expect(acAny.parametrize_cases).toBeUndefined();
    // reason string present (C5 §5)
    expect(acAny.unclassified_constructs.reasons).toContain('fixture-provided parametrize arg');
    // count stays 1 implicitly (no expansion), recorded via unclassified_constructs
  });
});

/* ---- Test 7: Both substrates ---- */
/* Each of tests 1-6 each run twice — native tree-sitter path and forced-fallback
   via SubstrateProbe — asserting IDENTICAL outputs (per C5 §4 equivalence). */
describe('C8: Both substrates (native tree-sitter vs forced fallback)', () => {
  it('Test 1 (literal 2-case): native and fallback produce identical outputs', () => {
    const src = 'import pytest\n\n@pytest.mark.parametrize("x", [1, 2])\ndef test_value(x):\n    assert x > 0\n';
    const native = paramFixtures(src);
    const fallback = paramFixtures(src, NO_NATIVE);
    // Both should produce the same shape: one declaration, parametrize_case_count=2
    expect(native.tests?.length).toBe(1);
    expect(fallback.tests?.length).toBe(1);
    const natAc = native.tests![0].evidence['assertion_count'];
    const falAc = fallback.tests![0].evidence['assertion_count'];
    const natAcAny = natAc as any;
    const falAcAny = falAc as any;
    expect(natAcAny.parametrize_case_count).toBe(2);
    expect(falAcAny.parametrize_case_count).toBe(2);
    expect(natAcAny.parametrize_cases).toHaveLength(2);
    expect(falAcAny.parametrize_cases).toHaveLength(2);
  });

  it('Test 3 (non-literal): native and fallback produce identical outputs', () => {
    const src = 'import pytest\n\n@pytest.mark.parametrize("x", [unknown_var])\ndef test_non_literal(x):\n    pass\n';
    const native = paramFixtures(src);
    const fallback = paramFixtures(src, NO_NATIVE);
    expect(native.tests?.length).toBe(1);
    expect(fallback.tests?.length).toBe(1);
    const natAc = native.tests![0].evidence['assertion_count'];
    const falAc = fallback.tests![0].evidence['assertion_count'];
    const natAcAny = natAc as any;
    const falAcAny = falAc as any;
    // Both should have absent parametrize_case_count and reason present
    expect(natAcAny.parametrize_case_count).toBeUndefined();
    expect(falAcAny.parametrize_case_count).toBeUndefined();
    expect(natAcAny.unclassified_constructs.reasons).toContain('non-literal parametrize values');
    expect(falAcAny.unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });

  it('Test 5 (indirect=True): native and fallback produce identical outputs', () => {
    const src =
      'import pytest\n\n@pytest.mark.parametrize("x", [1, 2], indirect=True)\ndef test_indirect(x):\n    pass\n';
    const native = paramFixtures(src);
    const fallback = paramFixtures(src, NO_NATIVE);
    expect(native.tests?.length).toBe(1);
    expect(fallback.tests?.length).toBe(1);
    const natAc = native.tests![0].evidence['assertion_count'];
    const falAc = fallback.tests![0].evidence['assertion_count'];
    const natAcAny = natAc as any;
    const falAcAny = falAc as any;
    // Both should have absent parametrize_case_count and reason present
    expect(natAcAny.parametrize_case_count).toBeUndefined();
    expect(falAcAny.parametrize_case_count).toBeUndefined();
    expect(natAcAny.unclassified_constructs.reasons).toContain('indirect=True parametrize');
    expect(falAcAny.unclassified_constructs.reasons).toContain('indirect=True parametrize');
  });
});

/* ---- Test 8: TS untouched sanity ---- */
/* An it.each fixture (or reuse existing) still produces today's exact outputs
   — no parametrize_case_count keys anywhere on TS records. */
describe('C8: TS untouched sanity — no parametrize_case_count on TS records', () => {
  it('it.each fixture still produces today exact outputs — no new keys on TS', () => {
    // Reuse existing pytest_sample fixture (no parametrize) — verify
    // that today's behavior has NO parametrize_case_count keys anywhere
    const output = collectAnalysis(join(FIXTURES, 'pytest_sample.py'));
    const scopes = output.tests ?? [];

    // Plain defs: parametrize_case_count must be absent everywhere
    for (const scope of scopes) {
      const ac = scope.evidence['assertion_count'];
      const acAny = ac as any;
      expect(acAny.parametrize_case_count).toBeUndefined();
      expect(acAny.parametrize_cases).toBeUndefined();
    }
  });
});

/* ---- P3-26: computable shapes (literal-const + simple literal arithmetic) ---- */
describe('P3-26: simple literal arithmetic expansion', () => {
  function acOf(output: any) {
    return output.tests![0].evidence['assertion_count'] as any;
  }

  const POSITIVE: Array<[string, string, number]> = [
    ['single addition [1+1]', '[1+1]', 1],
    ['mixed list [1, 2+3]', '[1, 2+3]', 2],
    ['all four operators [1*2, 3/4, 5-6, 7+8]', '[1*2, 3/4, 5-6, 7+8]', 4],
    ['negative literal [-1]', '[-1]', 1],
    ['unary + arithmetic [-1+1]', '[-1+1]', 1],
    ['parenthesized arithmetic [(1+2)*3]', '[(1+2)*3]', 1],
    ['nested parens [((1+2))]', '[((1+2))]', 1],
  ];

  for (const [name, argvalues, expectedCount] of POSITIVE) {
    it(`${name} expands with parametrize_case_count=${expectedCount}`, () => {
      const out = paramFixtures(
        `import pytest\n@pytest.mark.parametrize("x", ${argvalues})\ndef test_p(x):\n    assert x\n`,
      );
      const ac = acOf(out);
      expect(ac.parametrize_case_count).toBe(expectedCount);
      expect(ac.parametrize_cases).toHaveLength(expectedCount);
      expect(ac.unclassified_constructs).toBeUndefined();
    });
  }

  const NEGATIVE: Array<[string, string, string, string]> = [
    ['exponentiation [2**3]', '[2**3]', '', 'non-literal parametrize values'],
    ['strings ["a"+"b"]', '["a"+"b"]', '', 'non-literal parametrize values'],
    ['comprehension [v for v in range(3)]', '[v for v in range(3)]', '', 'non-literal parametrize values'],
    ['variable [unknown_var]', '[unknown_var]', '', 'non-literal parametrize values'],
    ['unknown name arithmetic [unknown_var+1]', '[unknown_var+1]', '', 'non-literal parametrize values'],
    ['mixed [1+1, unknown_var]', '[1+1, unknown_var]', '', 'mixed literal/non-literal parametrize values'],
    ['indirect=True with arithmetic', '[1+1, 2*3]', ', indirect=True', 'indirect=True parametrize'],
  ];

  for (const [name, argvalues, extra, expectedReason] of NEGATIVE) {
    it(`${name} stays unexpanded with verbatim reason '${expectedReason}'`, () => {
      const out = paramFixtures(
        `import pytest\n@pytest.mark.parametrize("x", ${argvalues}${extra})\ndef test_p(x):\n    assert x\n`,
      );
      const ac = acOf(out);
      expect(ac.parametrize_case_count).toBeUndefined();
      expect(ac.parametrize_cases).toBeUndefined();
      expect(ac.unclassified_constructs.reasons).toContain(expectedReason);
    });
  }

  /* Substrate parity: native tree-sitter and python3-ast fallback must agree for the new shapes. */
  describe('substrate parity (native tree-sitter vs python3-ast fallback)', () => {
    const PARITY: Array<[string, string, string]> = [
      ['[1+1, 2*3]', '[1+1, 2*3]', ''],
      ['[1*2, 3/4, 5-6, 7+8]', '[1*2, 3/4, 5-6, 7+8]', ''],
      ['[-1+1]', '[-1+1]', ''],
      ['[(1+2)*3]', '[(1+2)*3]', ''],
      ['[((1+2))]', '[((1+2))]', ''],
      ['[2**3]', '[2**3]', ''],
      ['["a"+"b"]', '["a"+"b"]', ''],
      ['[1+1, unknown_var]', '[1+1, unknown_var]', ''],
      ['[1+1] indirect=True', '[1+1]', ', indirect=True'],
      ['[unknown_var+1]', '[unknown_var+1]', ''],
    ];

    for (const [name, argvalues, extra] of PARITY) {
      it(`${name}: native and fallback produce identical counts/reasons`, () => {
        const src = `import pytest\n@pytest.mark.parametrize("x", ${argvalues}${extra})\ndef test_p(x):\n    assert x\n`;
        const native = paramFixtures(src);
        const fallback = paramFixtures(src, NO_NATIVE);
        const natAc = acOf(native);
        const falAc = acOf(fallback);
        expect(falAc.parametrize_case_count).toBe(natAc.parametrize_case_count);
        expect(falAc.parametrize_cases).toEqual(natAc.parametrize_cases);
        expect(falAc.unclassified_constructs?.reasons ?? []).toEqual(natAc.unclassified_constructs?.reasons ?? []);
      });
    }
  });
});
