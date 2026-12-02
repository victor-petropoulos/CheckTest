/* ============================================================
 * AD-2 C9 remediation — branch-coverage tests for parametrize classification
 * Each test encodes a C5 §2 / §1.2 row and asserts through public collectAnalysis.
 * ============================================================
 */

import { collectAnalysis, type SubstrateProbe } from '../../../src/adapters/python/collector';

const NO_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    throw new Error(`simulated prebuild miss for ${id}`);
  },
};

function py(src: string, probe?: SubstrateProbe) {
  const { mkdtempSync, writeFileSync } = require('fs') as typeof import('fs');
  const { join } = require('path') as typeof import('path');
  const { tmpdir } = require('os') as typeof import('os');
  const dir = mkdtempSync(join(tmpdir(), 'param-cls-'));
  const file = join(dir, 'case.py');
  writeFileSync(file, src, 'utf8');
  return collectAnalysis(file, probe ? { substrateProbe: probe } : undefined);
}

function ac(output: any) {
  return output.tests[0].evidence['assertion_count'] as any;
}

describe('C9: parametrize classification branch coverage (C5 §1.2 / §2)', () => {
  // C5 §1.2(c): argnames as list of name strings ['a','b'] — statically parseable
  it('C5 §1.2(c) argnames list-of-strings is EXPANDABLE', () => {
    const out = py(
      'import pytest\n@pytest.mark.parametrize(["a","b"], [(1,2),(3,4)])\ndef test_pair(a,b):\n    assert a < b\n',
    );
    expect(out.tests).toHaveLength(1);
    expect(ac(out).parametrize_case_count).toBe(2);
    expect(ac(out).parametrize_cases).toEqual([{ index: 0 }, { index: 1 }]);
  });

  // C5 §1.2(d): literal constant elements include float/bool/None/negative and tuple
  it('C5 §1.2(d) literal constants (float/bool/None/negative/tuple) are EXPANDABLE', () => {
    const out = py(
      'import pytest\n@pytest.mark.parametrize("x", [1.5, True, False, None, -1, (1, 2)])\ndef test_lits(x):\n    assert x is not object()\n',
    );
    expect(ac(out).parametrize_case_count).toBe(6);
    expect(ac(out).parametrize_cases).toHaveLength(6);
  });

  // C5 §2: indirect=False means not indirect — normal classification applies
  it('C5 §2 indirect=False does not trigger INDIRECT; literal values EXPANDABLE', () => {
    const out = py(
      'import pytest\n@pytest.mark.parametrize("x", [1, 2], indirect=False)\ndef test_indirect_false(x):\n    assert x\n',
    );
    expect(ac(out).parametrize_case_count).toBe(2);
    expect(ac(out).unclassified_constructs).toBeUndefined();
  });

  // C5 §2: indirect=<non-literal> => INDIRECT
  it('C5 §2 indirect=<non-literal> yields INDIRECT reason', () => {
    const out = py(
      'import pytest\n@pytest.mark.parametrize("x", [1, 2], indirect=SOME_FLAG)\ndef test_indirect_var(x):\n    pass\n',
    );
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('indirect=True parametrize');
  });

  // C5 §2: argnames non-literal => NON-LITERAL
  it('C5 §2 non-literal argnames yields NON-LITERAL reason', () => {
    const out = py(
      'import pytest\nNAMES = "x"\n@pytest.mark.parametrize(NAMES, [1, 2])\ndef test_bad_names(x):\n    pass\n',
    );
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });

  // C5 §2: argvalues not a literal list => NON-LITERAL
  it('C5 §2 argvalues not a literal list yields NON-LITERAL reason', () => {
    const out = py(
      'import pytest\nVALS = [1, 2]\n@pytest.mark.parametrize("x", VALS)\ndef test_bad_vals(x):\n    pass\n',
    );
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });

  // C5 §2: argvalues missing (only argnames) => NON-LITERAL
  it('C5 §2 missing argvalues yields NON-LITERAL reason', () => {
    const out = py('import pytest\n@pytest.mark.parametrize("x")\ndef test_missing_vals(x):\n    pass\n');
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });

  // C5 §2: all-non-literal elements => NON-LITERAL (not mixed)
  it('C5 §2 all-non-literal argvalues yields NON-LITERAL reason', () => {
    const out = py('import pytest\n@pytest.mark.parametrize("x", [foo, bar])\ndef test_all_nonlit(x):\n    pass\n');
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('non-literal parametrize values');
  });

  // C5 §3: fixture-provided param with typed/default/splat forms still visible statically
  it('C5 §3 typed/default fixture-provided params yield FIXTURE-ARG reason', () => {
    const out = py('def test_typed(fix: int, other=1, *args, **kwargs):\n    pass\n');
    expect(ac(out).parametrize_case_count).toBeUndefined();
    expect(ac(out).unclassified_constructs.reasons).toContain('fixture-provided parametrize arg');
  });

  // C5 §1.2(c) + substrate parity: argnames list form identical on fallback
  it('C5 §1.2(c)/§4 argnames list-of-strings identical on python3-ast fallback', () => {
    const src =
      'import pytest\n@pytest.mark.parametrize(["a","b"], [(1,2),(3,4)])\ndef test_pair(a,b):\n    assert a < b\n';
    const native = py(src);
    const fallback = py(src, NO_NATIVE);
    expect(ac(native).parametrize_case_count).toBe(2);
    expect(ac(fallback).parametrize_case_count).toBe(2);
    expect(ac(fallback).parametrize_cases).toEqual(ac(native).parametrize_cases);
  });

  // C5 §2: indirect=<non-literal> on fallback — substrate parity
  it('C5 §2/§4 indirect=<non-literal> identical on python3-ast fallback', () => {
    const src =
      'import pytest\n@pytest.mark.parametrize("x", [1, 2], indirect=SOME_FLAG)\ndef test_indirect_var(x):\n    pass\n';
    const native = py(src);
    const fallback = py(src, NO_NATIVE);
    expect(ac(native).unclassified_constructs.reasons).toContain('indirect=True parametrize');
    expect(ac(fallback).unclassified_constructs.reasons).toContain('indirect=True parametrize');
  });

  // C5 §2 row 62 / §3: parametrize-declared literal cases remain EXPANDABLE even when the def
  // carries an extra fixture-provided param (not in argnames). The parametrize is enumerable;
  // the extra fixture is a separate conftest-absent concern and does not emit FIXTURE-ARG.
  it('C5 §2/§3 literal parametrize with extra fixture arg stays EXPANDABLE (no FIXTURE-ARG)', () => {
    const out = py('import pytest\n@pytest.mark.parametrize("x", [1, 2])\ndef test_m(x, myfixture):\n    assert x\n');
    expect(ac(out).parametrize_case_count).toBe(2);
    expect(ac(out).parametrize_cases).toEqual([{ index: 0 }, { index: 1 }]);
    expect(ac(out).unclassified_constructs).toBeUndefined();
  });
});
