import ts from 'typescript';

import {
  ANALYSIS_SCOPE,
  ANALYZER_ID,
  ASSERTION_FORM_BY_MATCHER,
  ASSERTION_NEGATED_FORM_BY_MATCHER,
  COLLECTOR_VERSION,
  SUPPORTED_ASSERTION_FORMS,
  SUPPORTED_FRAMEWORKS,
  UNSUPPORTED_ASSERTION_NAMESPACES,
  classifyForm,
  classifyTestDeclaration,
  collectTestAliases,
  collectTestShadows,
  declarationSite,
  detectFramework,
  detectFrameworkDetail,
  isExpectChain,
  literalTableRows,
  looksLikeCustomHelper,
  rootIdentifier,
} from '../../src/adapters/typescript/support';

function parse(source: string): ts.SourceFile {
  return ts.createSourceFile('sample.ts', source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
}

function firstStatement(source: string): ts.Statement {
  const statements = parse(source).statements;
  const first = statements[0];
  if (first === undefined) {
    throw new Error(`no statement parsed from: ${source}`);
  }
  return first;
}

function firstExpression(source: string): ts.Expression {
  const statement = firstStatement(source);
  if (!ts.isExpressionStatement(statement)) {
    throw new Error(`not an expression statement: ${source}`);
  }
  return statement.expression;
}

describe('support — published syntax surface (A9)', () => {
  it('publishes exactly the 49 supported assertion form IDs', () => {
    expect([...SUPPORTED_ASSERTION_FORMS].sort()).toEqual(
      [
        'expect-to-be',
        'expect-to-equal',
        'expect-to-be-truthy',
        'expect-to-be-falsy',
        'expect-to-match-snapshot',
        'expect-to-throw',
        'expect-rejects-to-throw',
        'expect-to-contain',
        'expect-matcher-utils',
        'expect-to-match-object',
        'expect-to-have-been-called-times',
        'expect-to-be-undefined',
        'expect-to-have-property',
        'expect-to-be-defined',
        'expect-to-have-length',
        'expect-to-be-greater-than',
        'expect-to-be-null',
        'expect-to-match',
        'expect-to-have-been-called',
        'expect-to-have-been-called-with',
        'expect-to-match-inline-snapshot',
        'expect-to-be-greater-than-or-equal',
        'expect-to-be-less-than',
        'expect-to-be-less-than-or-equal',
        'expect-to-be-close-to',
        'expect-to-be-instance-of',
        'expect-to-strict-equal',
        'expect-to-be-type-of',
        'expect-to-have-been-last-called-with',
        'expect-to-have-been-nth-called-with',
        'expect-not-to-be',
        'expect-not-to-contain',
        'expect-not-to-have-property',
        'expect-not-to-be-null',
        'expect-not-to-throw',
        'expect-not-to-have-been-called',
        'expect-not-to-have-been-called-with',
        'expect-not-to-have-been-nth-called-with',
        'expect-not-to-have-been-last-called-with',
        'expect-not-to-be-less-than',
        'expect-not-to-be-less-than-or-equal',
        'expect-not-to-be-close-to',
        'expect-not-to-be-instance-of',
        'expect-not-to-strict-equal',
        'expect-not-to-be-type-of',
        'supertest-expect-status',
        'supertest-expect-body',
        // P3-18 (owner ruling #11) — chai + should.js assertion vocabulary.
        'chai-to-equal',
        'should-to-equal',
      ].sort(),
    );
  });

  // Reviewer M7 parity guard — the matcher maps are the classifier's vocabulary;
  // every form they emit must be a published supported form (no drift between
  // the maps and SUPPORTED_ASSERTION_FORMS). Drift check: removing a form ID
  // from SUPPORTED_ASSERTION_FORMS while a matcher still maps to it fails here.
  it('matcher-map values are all published supported assertion forms', () => {
    const supported = new Set(SUPPORTED_ASSERTION_FORMS);
    for (const form of Object.values(ASSERTION_FORM_BY_MATCHER)) {
      expect(supported.has(form)).toBe(true);
    }
    for (const form of Object.values(ASSERTION_NEGATED_FORM_BY_MATCHER)) {
      expect(supported.has(form)).toBe(true);
    }
  });

  it('publishes the framework allowlist as jest, vitest, mocha and bun', () => {
    expect([...SUPPORTED_FRAMEWORKS]).toEqual(['jest', 'vitest', 'mocha', 'bun']);
  });

  it('publishes constant collector identity (no timestamps)', () => {
    expect(ANALYZER_ID).toBe('typescript-jest-adapter');
    expect(COLLECTOR_VERSION).toBe('0.1.0');
    expect(ANALYSIS_SCOPE).toBe('test-body');
  });
});

describe('detectFramework', () => {
  it.each([
    ["import { it } from '@jest/globals';", 'jest'],
    ["import { expect } from 'jest';", 'jest'],
    ["import '@jest/expect';", 'jest'],
    ["import '@jest/fake-timers';", 'jest'],
    ["import Jest from 'jest';", 'jest'],
    ["import * as J from 'jest';", 'jest'],
    ["import {} from 'jest';", 'jest'],
    ["import { it, expect } from 'vitest';", 'vitest'],
    // bun:test is a runtime import too — reported as its own framework, never
    // relabelled jest/vitest (guardrail).
    ["import { test, expect } from 'bun:test';", 'bun'],
    ["import { describe, it, expect } from 'bun:test';", 'bun'],
    ['const x = 1;', 'unknown'],
    // `@jest/types` and friends ship no runtime code — a bare or named import of
    // them is not evidence that the file runs under Jest.
    ["import '@jest/types';", 'unknown'],
    ["import { Config } from '@jest/types';", 'unknown'],
    ["import type { Config } from '@jest/types';", 'unknown'],
    // Type-only imports are erased before execution, so they prove nothing about
    // the runtime framework.
    ["import type { it } from 'jest';", 'unknown'],
    ["import type * as J from 'jest';", 'unknown'],
    ["import { type Config } from 'jest';", 'unknown'],
    // One value specifier keeps the import a runtime import.
    ["import { expect, type Config } from 'jest';", 'jest'],
    // Two frameworks in one file: reported explicitly, never first-wins.
    ["import { it } from '@jest/globals';\nimport { vi } from 'vitest';", 'mixed'],
  ])('detects %s as %s', (source, expected) => {
    expect(detectFramework(parse(source))).toBe(expected);
  });

  it('reports mixed frameworks independently of import order', () => {
    const jestThenVitest = "import { it } from '@jest/globals';\nimport { vi } from 'vitest';";
    const vitestThenJest = "import { vi } from 'vitest';\nimport { it } from '@jest/globals';";
    expect(detectFramework(parse(jestThenVitest))).toBe('mixed');
    expect(detectFramework(parse(vitestThenJest))).toBe('mixed');
  });

  // Option A (2026-11-02): Vitest's `globals: true` exposes `vi` on the global
  // scope, so a member call `vi.<name>(...)` is a runtime Vitest signal even
  // when the file has no vitest import declaration.
  it.each([
    ['vi.fn();', 'vitest'],
    ["vi.mock('./mod');", 'vitest'],
    ["const m = vi.fn();\nvi.mock('./mod');", 'vitest'],
    ['beforeEach(() => { vi.clearAllMocks(); });', 'vitest'],
    // Receiver must be the BARE identifier `vi`: a property named `vi` on
    // another object is not the Vitest global, and a longer identifier is not
    // the `vi` global.
    ['obj.vi.fn();', 'unknown'],
    ['myvi.fn();', 'unknown'],
    ['vi();', 'unknown'],
  ])('detects global vi usage %s as %s', (source, expected) => {
    expect(detectFramework(parse(source))).toBe(expected);
  });

  it('reports a jest import plus global vi usage as mixed', () => {
    const source = "import { it } from '@jest/globals';\nit('x', () => { vi.fn(); });";
    expect(detectFramework(parse(source))).toBe('mixed');
  });

  it('keeps a type-only vitest import plus global vi usage as vitest', () => {
    const source = "import type { Mock } from 'vitest';\nconst m: Mock = vi.fn();";
    expect(detectFramework(parse(source))).toBe('vitest');
  });
});

// P1-18 (§18): a LOCAL binding of `vi` shadows the Vitest global, so a
// `vi.<name>(...)` call on it is not runtime evidence — matching the existing
// imported-binding suppression. Recognition only: no verdict policy changes.
describe('detectFramework — local `vi` binding is not a vitest signal (P1-18)', () => {
  it.each([
    ['const vi = { fn: () => 1 };\nvi.fn();'],
    ['let vi: { fn(): number };\nvi = { fn: () => 1 };\nvi.fn();'],
    ['var vi = { fn: () => 1 };\nvi.fn();'],
    ['function setup(vi: { fn(): number }) { vi.fn(); }'],
    ['const fn = (vi: { fn(): number }) => vi.fn();'],
    ['function vi() {}\nvi.fn();'],
    ['const { vi } = helpers;\nvi.fn();'],
    ["import { vi } from './local-vi';\nvi.fn();"],
    // No binding at all but also no vitest evidence — `vi();` was already
    // unknown (non-member call) and stays unknown with a local binding too.
    ['const vi = { fn: () => 1 };\nvi();'],
  ])('treats a local vi binding as non-signal: %s', (source) => {
    expect(detectFramework(parse(source))).toBe('unknown');
  });

  it.each([
    ['vi.fn();'],
    ["const m = vi.fn();\nvi.mock('./mod');"],
    ["import type { Mock } from 'vitest';\nvi.fn();"],
    // Importing `vi` from vitest still detects vitest through the IMPORT rule;
    // the P1-18 guard only removes the member-call fallback.
    ["import { vi } from 'vitest';\nvi.fn();"],
  ])('still detects a real global vi signal: %s', (source) => {
    expect(detectFramework(parse(source))).toBe('vitest');
  });

  it('does not turn a bare-global file with a local `vi` into mixed', () => {
    const source = "const vi = { fn: () => 1 };\nit('x', () => { expect(vi.fn()).toBe(1); });";
    expect(detectFrameworkDetail(parse(source))).toEqual({ framework: 'jest', derived: true });
  });
});

// P1.3 — bare-global test-declaration detection. When no runtime framework
// import or `vi.*` signal is present, a file that declares a bare `it`/`test`
// site AND calls bare `expect(...)` is DETECTED as jest, but only as a DERIVED
// signal (Provenance.DERIVED): bare globals are shared by jest/mocha/chai, so
// the framework is inferred, not observed (docs/limitations.md §4).
describe('detectFramework — bare-global derivation (P1.3)', () => {
  it.each([
    ["it('x', () => { expect(1).toBe(1); });", 'jest'],
    ["test('y', () => { expect('a').toEqual('a'); });", 'jest'],
    ["describe('d', () => { it('x', () => { expect(1).toBeTruthy(); }); });", 'jest'],
    // Conservative: only the fully-supported bare `it(...)`/`test(...)` form
    // triggers the fallback. A modifier/chained declaration (`it.each`,
    // `test.concurrent.only`) has an unscanned body and is reported as an
    // unsupported-form gap, so it must NOT be the reason a file is labelled jest
    // (Engram rev-1793641515161-4).
    ["it.each([[1]])('x', () => { expect(1).toBe(1); });", 'unknown'],
    ["test.concurrent.only('x', () => { expect(1).toBe(1); });", 'unknown'],
    // Phase 6 SP2: a bare declaration WITHOUT a bare `expect(` is now derived as
    // mocha (mocha-class), not unknown. The supertest-shaped fixture below moved.
    ["it('x', () => { request(app).get('/').expect(200); });", 'mocha'],
    // `expect(` alone — a setup/module file with no declaration — stays unknown.
    ['expect.extend({ toBeFoo() {} });', 'unknown'],
    // No declaration and no bare expect at all stays unknown.
    ['const x = 1;', 'unknown'],
    // An imported `it`/`expect` (here type-only) is a local binding, NOT a bare
    // global, so nothing is derived (case-26 vitest-no-runtime-import unchanged).
    ["import type { it } from 'vitest';\nit('x', () => { expect(1).toBe(1); });", 'unknown'],
    // An explicit unsupported-framework import (mocha) is never rewritten to
    // jest by the bare-global fallback (case-10 unchanged).
    ["import { expect, it } from 'mocha';\nit('x', () => { expect(1).toBe(1); });", 'unknown'],
  ])('detects %s as %s', (source, expected) => {
    expect(detectFramework(parse(source))).toBe(expected);
  });

  it('marks the bare-global signal DERIVED and an import signal not derived', () => {
    expect(detectFrameworkDetail(parse("it('x', () => { expect(1).toBe(1); });"))).toEqual({
      framework: 'jest',
      derived: true,
    });
    expect(
      detectFrameworkDetail(parse("import { it } from '@jest/globals';\nit('x', () => { expect(1).toBe(1); });")),
    ).toEqual({ framework: 'jest', derived: false });
    // bun:test runtime import is a DIRECT observation, never DERIVED.
    expect(detectFrameworkDetail(parse("import { test, expect } from 'bun:test';"))).toEqual({
      framework: 'bun',
      derived: false,
    });
    // No evidence at all is neither jest nor derived.
    expect(detectFrameworkDetail(parse('const x = 1;'))).toEqual({
      framework: 'unknown',
      derived: false,
    });
  });
});

describe('classifyForm', () => {
  it.each([
    ['expect(x).toBe(y);', 'expect-to-be'],
    ['expect(x).toEqual(y);', 'expect-to-equal'],
    ['expect(x).toBeTruthy();', 'expect-to-be-truthy'],
    ['expect(x).toBeFalsy();', 'expect-to-be-falsy'],
    ['expect(fn).toThrow();', 'expect-to-throw'],
    ['expect(x).toMatchSnapshot();', 'expect-to-match-snapshot'],
    ['await expect(p).rejects.toThrow();', 'expect-rejects-to-throw'],
    ['await expect(p).rejects.toThrow(Error);', 'expect-rejects-to-throw'],
    ['expect(x).toContain(y);', 'expect-to-contain'],
    ['expect(x).toMatchObject(y);', 'expect-to-match-object'],
    ['expect(x).toHaveBeenCalledTimes(1);', 'expect-to-have-been-called-times'],
    ['expect.any(String);', 'expect-matcher-utils'],
    ['expect.objectContaining({ a: 1 });', 'expect-matcher-utils'],
    ['expect.arrayContaining([1]);', 'expect-matcher-utils'],
    ['expect.stringContaining("x");', 'expect-matcher-utils'],
    // Dogfood-gap-closure (council FROZEN FORM SET, 2026-11-22) — plain matchers.
    ['expect(x).toBeUndefined();', 'expect-to-be-undefined'],
    ['expect(x).toHaveProperty("a");', 'expect-to-have-property'],
    ['expect(x).toBeDefined();', 'expect-to-be-defined'],
    ['expect(x).toHaveLength(2);', 'expect-to-have-length'],
    ['expect(x).toBeGreaterThan(1);', 'expect-to-be-greater-than'],
    ['expect(x).toBeNull();', 'expect-to-be-null'],
    ['expect(x).toMatch(/a/);', 'expect-to-match'],
    ['expect(fn).toHaveBeenCalled();', 'expect-to-have-been-called'],
    ['expect(fn).toHaveBeenCalledWith(1);', 'expect-to-have-been-called-with'],
    ['expect(x).toMatchInlineSnapshot();', 'expect-to-match-inline-snapshot'],
    ['expect(x).toBeGreaterThanOrEqual(1);', 'expect-to-be-greater-than-or-equal'],
    // — negated forms (sync, literal `.not` on a direct expect call).
    ['expect(x).not.toBe(y);', 'expect-not-to-be'],
    ['expect(x).not.toContain(y);', 'expect-not-to-contain'],
    ['expect(x).not.toHaveProperty("a");', 'expect-not-to-have-property'],
    ['expect(x).not.toBeNull();', 'expect-not-to-be-null'],
    ['expect(fn).not.toThrow();', 'expect-not-to-throw'],
    ['expect(fn).not.toHaveBeenCalled();', 'expect-not-to-have-been-called'],
    ['expect(fn).not.toHaveBeenCalledWith(1);', 'expect-not-to-have-been-called-with'],
    ['expect(fn).not.toBeCalledWith(1);', 'expect-not-to-have-been-called-with'],
    ['expect(fn).not.toHaveBeenNthCalledWith(2, 1);', 'expect-not-to-have-been-nth-called-with'],
    ['expect(fn).not.toHaveBeenLastCalledWith(1);', 'expect-not-to-have-been-last-called-with'],
    // P3-18 (owner ruling #11) — chai + should.js assertion vocabulary.
    ['expect(x).to.equal(y);', 'chai-to-equal'],
    ['expect(x).to.eql(y);', 'chai-to-equal'],
    ['expect(x).to.be.equal(y);', 'chai-to-equal'],
    ['x.should.equal(y);', 'should-to-equal'],
    ['x.should.eql(y);', 'should-to-equal'],
    ['x.should.be.equal(y);', 'should-to-equal'],
  ])('classifies %s as %s', (source, expected) => {
    expect(classifyForm(firstExpression(source))).toBe(expected);
  });

  // bun:test exposes the same Jest-compatible matcher surface as jest/vitest;
  // classifyForm is framework-agnostic (matcher-name driven), so the shared
  // forms are conformance-pinned here for bun:test callers too (toBe / toEqual /
  // toMatchObject and friends).
  it('classifies the shared Jest-compatible matcher surface used by bun:test', () => {
    expect(classifyForm(firstExpression('expect(1).toBe(1);'))).toBe('expect-to-be');
    expect(classifyForm(firstExpression('expect({ a: 1 }).toEqual({ a: 1 });'))).toBe('expect-to-equal');
    expect(classifyForm(firstExpression('expect({ a: 1, b: 2 }).toMatchObject({ a: 1 });'))).toBe(
      'expect-to-match-object',
    );
    expect(classifyForm(firstExpression('expect(true).toBeTruthy();'))).toBe('expect-to-be-truthy');
    expect(classifyForm(firstExpression('expect([1, 2]).toContain(1);'))).toBe('expect-to-contain');
  });

  it.each([
    'expect(x)[m]();',
    // dogfood-gap-closure near-misses (OQ1): computed `.not` and async negation
    // must stay UNKNOWN — they are not the sync literal-`.not` shape.
    'expect(x).not[m]();',
    'await expect(p).rejects.not.toBe(x);',
    'assert.equal(x, y);',
    'foo(x);',
    // P3-18 near-misses — unmapped chai/should chains stay null (gap).
    'expect(x).to.be.true;',
    'expect(x).to.have.nested.property(y);',
    'expect(x).foo.equal(y);',
    'chai.expect(x).to.equal(y);',
    'should.equal(x, y);',
    'expect(x).equal(y);',
  ])('returns null for unsupported chain %s', (source) => {
    expect(classifyForm(firstExpression(source))).toBeNull();
  });
});

// P3-22 — computed-matcher literal-const resolution (owner ruling 2026-12-14).
// STRING-LITERAL-ONLY: a direct string literal or an identifier whose nearest
// in-scope initializer is a string literal resolves to the underlying matcher
// form; a computed `.not` with a resolvable literal maps to the negated form.
// Every other computed form stays null (unclassified / INDETERMINATE).
describe('P3-22 — computed-matcher literal-const resolution', () => {
  function classifySecond(source: string): string | null {
    const sf = parse(source);
    const stmt = sf.statements[1];
    if (!ts.isExpressionStatement(stmt)) throw new Error('expected expression statement');
    return classifyForm(stmt.expression);
  }

  it('resolves string-literal-const computed matcher to underlying matcher form', () => {
    expect(classifySecond("const m = 'toBe';\nexpect(1)[m](1);")).toBe('expect-to-be');
  });

  it('resolves direct string-literal element access to underlying matcher form', () => {
    expect(classifyForm(firstExpression("expect(1)['toBe'](1);"))).toBe('expect-to-be');
  });

  it('resolves literal-const computed matcher on `.not` to the negated form', () => {
    expect(classifySecond("const m = 'toBe';\nexpect(1).not[m](1);")).toBe('expect-not-to-be');
  });

  it('resolves direct string-literal computed `.not` to the negated form', () => {
    expect(classifyForm(firstExpression("expect(1).not['toBe'](1);"))).toBe('expect-not-to-be');
  });

  it('returns null for non-literal computed matcher (call initializer)', () => {
    expect(classifySecond('const m = getMatcher();\nexpect(1)[m](1);')).toBeNull();
  });

  it('returns null for non-literal computed matcher (property access initializer)', () => {
    expect(classifySecond("const obj = { m: 'toBe' };\nexpect(1)[obj.m](1);")).toBeNull();
  });
});

// P3-18 (owner ruling #11) — chai + should.js assertion vocabulary parity.
// The two new form IDs are published; classifyForm maps the mapped chai/should
// chains to them; unmapped (near-miss) chains stay null (unsupported-form
// gap — never a fabricated count). The assert namespace is frozen.
describe('P3-18 — chai + should.js assertion vocabulary', () => {
  it('publishes the new form IDs in SUPPORTED_ASSERTION_FORMS', () => {
    expect(SUPPORTED_ASSERTION_FORMS).toContain('chai-to-equal');
    expect(SUPPORTED_ASSERTION_FORMS).toContain('should-to-equal');
  });

  it('maps chai equal/eql chains through classifyForm to chai-to-equal', () => {
    expect(classifyForm(firstExpression('expect(x).to.equal(y);'))).toBe('chai-to-equal');
    expect(classifyForm(firstExpression('expect(x).to.eql(y);'))).toBe('chai-to-equal');
    expect(classifyForm(firstExpression('expect(x).to.be.equal(y);'))).toBe('chai-to-equal');
  });

  it('maps should.js .should equal/eql chains through classifyForm to should-to-equal', () => {
    expect(classifyForm(firstExpression('x.should.equal(y);'))).toBe('should-to-equal');
    expect(classifyForm(firstExpression('x.should.eql(y);'))).toBe('should-to-equal');
    expect(classifyForm(firstExpression('x.should.be.equal(y);'))).toBe('should-to-equal');
  });

  it('keeps unmapped chai/should chains null (near-miss stays unsupported-form gap)', () => {
    for (const source of [
      'expect(x).to.be.true;',
      'expect(x).to.have.nested.property(y);',
      'expect(x).foo.equal(y);',
      'expect(x).equal(y);',
      'chai.expect(x).to.equal(y);',
      'should.equal(x, y);',
    ]) {
      expect(classifyForm(firstExpression(source))).toBeNull();
    }
  });

  it('keeps the assert namespace frozen', () => {
    expect([...UNSUPPORTED_ASSERTION_NAMESPACES]).toEqual(['assert', 'chai', 'should']);
  });
});

describe('unrecognized-construct helpers', () => {
  it('detects expect-rooted chains including computed matchers', () => {
    expect(isExpectChain(firstExpression('expect(x).toBeGreaterThan(y);'))).toBe(true);
    expect(isExpectChain(firstExpression('expect(x)[m]();'))).toBe(true);
    expect(isExpectChain(firstExpression('await expect(p).rejects.toBe(x);'))).toBe(true);
    expect(isExpectChain(firstExpression('assert.equal(x, y);'))).toBe(false);
    expect(isExpectChain(firstExpression('makeUser();'))).toBe(false);
  });

  it('reports the namespace root of an unsupported assertion API', () => {
    expect(rootIdentifier(firstExpression('assert.equal(x, y);'))).toBe('assert');
    expect(rootIdentifier(firstExpression('expect(x).toBe(y);'))).toBeNull();
  });

  it('flags custom assertion helper names but not plain expect', () => {
    expect(looksLikeCustomHelper(firstExpression('expectValidUser(u);'))).toBe(true);
    expect(looksLikeCustomHelper(firstExpression('assertUserHasId(u);'))).toBe(true);
    expect(looksLikeCustomHelper(firstExpression('expect(x);'))).toBe(false);
    expect(looksLikeCustomHelper(firstExpression('makeUser();'))).toBe(false);
  });
});
describe('classifyTestDeclaration — chained callee roots', () => {
  const callee = (source: string): ts.Expression => {
    const expression = firstExpression(source);
    if (!ts.isCallExpression(expression)) {
      throw new Error(`not a call expression: ${source}`);
    }
    return expression.expression;
  };

  it('walks a PropertyAccess chain leftwards to the root identifier', () => {
    expect(classifyTestDeclaration(callee('test.concurrent.only("a", fn);'))).toEqual({
      root: 'test',
      modifier: 'concurrent.only',
    });
    expect(classifyTestDeclaration(callee('it.skip.each(t)("a", fn);'))).toEqual({
      root: 'it',
      modifier: 'skip.each',
    });
  });

  it('classifies a single-level modifier unchanged', () => {
    expect(classifyTestDeclaration(callee('it.each(t)("a", fn);'))).toEqual({
      root: 'it',
      modifier: 'each',
    });
    expect(classifyTestDeclaration(callee('it("a", fn);'))).toEqual({
      root: 'it',
      modifier: null,
    });
  });

  it('never silently omits a chained declaration', () => {
    for (const source of [
      'test.concurrent.only("a", fn);',
      'it.skip.each(t)("a", fn);',
      'test.concurrent.each(t)("a", fn);',
      'it.skipIf(c)("a", fn);',
    ]) {
      expect(classifyTestDeclaration(callee(source))).not.toBeNull();
    }
  });

  it('still returns null for a non-test root, however deeply chained', () => {
    expect(classifyTestDeclaration(callee('suite.each(t).only("a", fn);'))).toBeNull();
    expect(classifyTestDeclaration(callee('describe("a", fn);'))).toBeNull();
  });

  // Dogfood-gap-closure T13 (RED) — supertest LOCAL-VAR false positive.
  // A root identifier `test` that is SHADOWED by an in-file
  // VariableDeclaration whose initializer is NOT it/test (express corpus:
  // `var test = request(app).post('/')`, express.json.js:135-141) is a LOCAL
  // variable, not the global test root, so a chain on it is not a test
  // declaration. Written against the T14 signature (+ shadows parameter,
  // default empty); compile-RED until T14 adds the parameter.
  it('returns null for a chain rooted at a shadowed test name', () => {
    const shadows = new Set(['test']);
    expect(classifyTestDeclaration(callee("test.set('Content-Type');"), new Map(), shadows)).toBeNull();
    expect(classifyTestDeclaration(callee("test.write('{}');"), new Map(), shadows)).toBeNull();
    expect(classifyTestDeclaration(callee('test.expect(413);'), new Map(), shadows)).toBeNull();
    // An empty shadow set keeps the pre-guard behavior pin (no over-suppression).
    expect(classifyTestDeclaration(callee("test.set('Content-Type');"), new Map(), new Set())).toEqual({
      root: 'test',
      modifier: 'set',
    });
  });
});

describe('classifyTestDeclaration characterization (Phase 6 SP1)', () => {
  const decls = (src: string): Array<ReturnType<typeof classifyTestDeclaration>> => {
    const sf = ts.createSourceFile('t.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    const out: Array<ReturnType<typeof classifyTestDeclaration>> = [];
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) out.push(classifyTestDeclaration(n.expression));
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  };
  it('direct + property chain + modifier', () => {
    expect(decls('it("a", f);')).toEqual([{ root: 'it', modifier: null }]);
    expect(decls('test.concurrent("a", f);')).toEqual([{ root: 'test', modifier: 'concurrent' }]);
    expect(decls('foo.bar("a", f);')).toEqual([null]);
  });
  it('conditional both/one/neither branch', () => {
    expect(decls('(c ? it : it)("a", f);')).toEqual([{ root: 'it', modifier: 'conditional' }]);
    expect(decls('(c ? it : other)("a", f);')).toEqual([{ root: 'it', modifier: 'conditional' }]);
    expect(decls('(c ? a : b)("a", f);')).toEqual([null]);
  });
  it('binary &&/|| both/one/neither operand', () => {
    expect(decls('(c && it)("a", f);')).toEqual([{ root: 'it', modifier: 'conditional' }]);
    expect(decls('(c || test)("a", f);')).toEqual([{ root: 'test', modifier: 'conditional' }]);
    expect(decls('(c && a)("a", f);')).toEqual([null]);
  });
  it('alias verified vs unresolved', () => {
    const aliases = new Map([['t', 'it']]);
    const sf = ts.createSourceFile('t.ts', 't("a", f);', ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    let res: ReturnType<typeof classifyTestDeclaration> = null;
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) res = classifyTestDeclaration(n.expression, aliases);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(res).toEqual({ root: 'it', modifier: 'aliased' });
  });
  it('peel: call chains, tagged template, parens', () => {
    expect(decls('it.skip.only("a", f);')).toEqual([{ root: 'it', modifier: 'skip.only' }]);
    expect(decls('((it))("a", f);')).toEqual([{ root: 'it', modifier: null }]);
  });
  it('unresolved alias -> null with empty alias map', () => {
    const src = 't("a", f);';
    const sf = ts.createSourceFile('t.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    let res: ReturnType<typeof classifyTestDeclaration> | 'unset' = 'unset';
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) res = classifyTestDeclaration(n.expression, new Map<string, string>());
      ts.forEachChild(n, visit);
    };
    visit(sf);
    expect(res).toBeNull();
  });
  it('tagged-template peel through calleeCore', () => {
    const peel = (src: string) => {
      const sf = ts.createSourceFile('t.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
      let res: ReturnType<typeof classifyTestDeclaration> = null;
      const visit = (n: ts.Node): void => {
        if (ts.isCallExpression(n)) res = classifyTestDeclaration(n.expression);
        ts.forEachChild(n, visit);
      };
      visit(sf);
      return res;
    };
    expect(peel('it`x`("a", f);')).toEqual({ root: 'it', modifier: null });
    expect(peel('x`y`("a", f);')).toBeNull();
  });
});

describe('mocha bare-global derivation (SP2)', () => {
  const fw = (src: string) =>
    detectFramework(ts.createSourceFile('t.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS));
  it('bare describe+it without expect or imports → mocha derived', () => {
    expect(fw("describe('s', () => { it('a', () => {}); });")).toBe('mocha');
  });
  it('bare it alone → mocha derived', () => expect(fw("it('a', () => {});")).toBe('mocha'));
  it('bare declaration + bare expect stays jest-derived (unchanged)', () => {
    expect(fw("it('a', () => { expect(1).toBe(1); });")).toBe('jest');
  });
  it('imported describe blocks derivation', () => {
    expect(fw("import { describe } from '@jest/globals';\ndescribe('s', () => { it('a', () => {}); });")).toBe('jest');
  });
  it('vitest import + bare describe → vitest (MIXED semantics unchanged)', () => {
    expect(fw("import { it } from 'vitest';\ndescribe('s', () => { it('a', () => {}); });")).toBe('vitest');
  });
});

describe('supertest chain forms (SP3)', () => {
  const form = (src: string): string | null => {
    const sf = ts.createSourceFile('t.ts', src, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    let out: string | null = null;
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n)) out = classifyForm(n) ?? out;
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return out;
  };
  it('request chain .expect(status) → supertest-expect-status', () => {
    expect(form("request(app).get('/').expect(201);")).toBe('supertest-expect-status');
  });
  it('request chain .expect(status, body) → supertest-expect-body', () => {
    expect(form("request(app).get('/').expect(201, 'Created');")).toBe('supertest-expect-body');
  });
  it('jest expect().toBe unaffected', () => {
    expect(form('expect(1).toBe(1);')).toBe('expect-to-be');
  });
  it('bare .expect() with no http-method chain does NOT classify as supertest', () => {
    expect(form('foo.bar.expect(1);')).toBeNull();
  });

  // Edge cases (critic C3) — guard boundaries pinned as regression tests.
  it('request(app).expect(200) with no HTTP-method segment → null', () => {
    expect(form('request(app).expect(200);')).toBeNull();
  });
  it('multi-method chain request(app).get().post().expect(200) → supertest-expect-status', () => {
    expect(form("request(app).get('/').post('/x').expect(200);")).toBe('supertest-expect-status');
  });
  it('chai.expect(foo).to.equal(bar) → null (namespace not supertest-shaped)', () => {
    expect(form('chai.expect(foo).to.equal(bar);')).toBeNull();
  });
  it('request(app).delete(...).expect() with no args → supertest-expect-status', () => {
    expect(form("request(app).delete('/x').expect();")).toBe('supertest-expect-status');
  });
  it('request(app).get().expect(200, expect(text)) → supertest-expect-body', () => {
    expect(form("request(app).get('/').expect(200, expect('text'));")).toBe('supertest-expect-body');
  });
  // C2/S binding resolution (2026-11-22) — a local variable whose initializer
  // chain carries the HTTP verb is recognized; a non-verb initializer is not.
  it('local var bound to a verb chain: const t = req(app).post("/"); t.expect(413) → supertest-expect-status', () => {
    expect(form("const t = req(app).post('/');\nt.expect(413);")).toBe('supertest-expect-status');
  });
  it('local var whose initializer has NO verb: const h = makeThing(); h.expect(413) → null', () => {
    expect(form('const h = makeThing();\nh.expect(413);')).toBeNull();
  });
  // C2/S order guard (Engram rev-1795392393776-3 / W2 F1) — binding resolution
  // binds only declarations TEXTUALLY BEFORE the use site. A forward reference
  // (use-before-declare) is not the recognized shape: const TDZ / var hoist are
  // outside it, so the chain stays unrecognized.
  it('forward-ref const (use BEFORE decl, TDZ) → null', () => {
    expect(form("res.expect(413);\nconst res = req(app).post('/');")).toBeNull();
  });
  it('forward-ref var (use BEFORE decl, hoist-legal) → null', () => {
    expect(form("res.expect(413);\nvar res = req(app).post('/');")).toBeNull();
  });
  it('forward-ref inside arrow with only a LATER outer decl → null', () => {
    expect(form("(run) => { res.expect(413); };\nconst res = req(app).post('/');")).toBeNull();
  });
  // Controls — legitimate backward reference still recognized; no binding stays null.
  it('control C backward ref: const res = ...; res.expect(413) → supertest-expect-status', () => {
    expect(form("const res = req(app).post('/');\nres.expect(413);")).toBe('supertest-expect-status');
  });
  it('control D no binding anywhere: res.expect(413) → null', () => {
    expect(form('res.expect(413);')).toBeNull();
  });
  // C5 — tail-chained .then: argCount taken from first classified node; documents
  // collector stop-descend (one finding) semantics. Current behavior pinned.
  it('tail-chained request(...).expect(201,"x").then(cb) → supertest-expect-body (inner expect wins in form())', () => {
    expect(form("request(app).get('/').expect(201,'x').then(cb);")).toBe('supertest-expect-body');
  });
});

describe('collectTestAliases / collectTestShadows — alias dataflow (P3-23)', () => {
  it('detects direct, transitive, member-alias and reassignment bindings', () => {
    const source = ['const t = it;', 'const u = t;', 'const s = it.skip;', 'let r;', 'r = test;'].join('\n');
    expect(collectTestAliases(parse(source))).toEqual(
      new Map<string, string>([
        ['t', 'it'],
        ['u', 'it'],
        ['s', 'it'],
        ['r', 'test'],
      ]),
    );
  });

  it('resolves a member chain through an alias root', () => {
    const source = 'const t = it;\nconst q = t.skip;\n';
    expect(collectTestAliases(parse(source))).toEqual(
      new Map<string, string>([
        ['t', 'it'],
        ['q', 'it'],
      ]),
    );
  });

  it('keeps non-root initializers as shadows and never shadows alias names', () => {
    const source = 'const x = obj.method;\nconst t = it;\nlet r;\nr = it;\n';
    expect([...collectTestShadows(parse(source))].sort()).toEqual(['x']);
  });

  it('a shadowed root makes member-alias initializers unresolvable', () => {
    const source = 'const it = request(app);\nconst s = it.skip;\n';
    expect(collectTestAliases(parse(source))).toEqual(new Map());
    expect([...collectTestShadows(parse(source))].sort()).toEqual(['it', 's']);
  });

  it('a reassignment to a non-root binds no alias', () => {
    const source = 'let t;\nt = helper;\n';
    expect(collectTestAliases(parse(source))).toEqual(new Map());
    expect([...collectTestShadows(parse(source))]).toEqual([]);
  });
});

describe('support — literal each table row counting (`as const`)', () => {
  function eachCall(source: string): {
    sf: ts.SourceFile;
    node: ts.CallExpression;
    calleeExpr: ts.Expression;
    table: ts.Expression | undefined;
  } {
    const sf = parse(source);
    const stmt = sf.statements[0];
    if (stmt === undefined || !ts.isExpressionStatement(stmt) || !ts.isCallExpression(stmt.expression)) {
      throw new Error(`not a call expression: ${source}`);
    }
    const node = stmt.expression;
    if (!ts.isCallExpression(node.expression)) throw new Error(`not an each call: ${source}`);
    return { sf, node, calleeExpr: node.expression.expression, table: node.expression.arguments[0] };
  }

  it('literalTableRows returns row count for `as const` literal tables', () => {
    expect(literalTableRows(eachCall("test.each([1, 2, 3] as const)('n', () => {});").table)).toBe(3);
    expect(literalTableRows(eachCall("test.each([['a', 'b']] as const)('n', () => {});").table)).toBe(1);
  });

  it('literalTableRows returns null for non-literal tables under `as const`', () => {
    expect(literalTableRows(eachCall("test.each(makeRows() as const)('n', () => {});").table)).toBeNull();
    expect(literalTableRows(firstExpression('test.each`template` as const'))).toBeNull();
  });

  it('declarationSite reports gap none and rowCount for an `as const` literal table', () => {
    const { sf, node, calleeExpr } = eachCall(
      "test.each([[1, 2], [3, 4]] as const)('adds', (a: number, b: number) => { expect(a + b).toBe(3); });",
    );
    const declaration = classifyTestDeclaration(calleeExpr);
    expect(declaration).toEqual({ root: 'test', modifier: 'each' });
    if (declaration === null) throw new Error('expected a test declaration');
    const site = declarationSite(sf, node, declaration);
    expect(site.gap).toBe('none');
    expect(site.rowCount).toBe(2);
  });

  it('declarationSite keeps unsupported-form gap for `makeRows() as const`', () => {
    const { sf, node, calleeExpr } = eachCall("test.each(makeRows() as const)('n', () => { expect(1).toBe(1); });");
    const declaration = classifyTestDeclaration(calleeExpr);
    if (declaration === null) throw new Error('expected a test declaration');
    const site = declarationSite(sf, node, declaration);
    expect(site.gap).toBe('unsupported-form');
    expect(site.rowCount).toBe(1);
  });
});
