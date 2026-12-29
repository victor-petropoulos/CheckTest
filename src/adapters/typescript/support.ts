/**
 * TypeScript/Jest adapter — supported-syntax surface (plan tasks 3 & 6; A1 + A9 + E + F).
 *
 * Everything the adapter CLAIMS to recognize is published here as data: the
 * framework allowlist, the 7 assertion form IDs (KickOff:84-90) and the
 * recognized test-declaration roots (F). The collector is the only caller;
 * nothing here evaluates rules.
 *
 * Dependency direction: adapter -> core. This module re-exports one core
 * constant (EVIDENCE_SCOPE_TEST_BODY) as ANALYSIS_SCOPE; it never imports
 * `src/rules`.
 */

import ts from 'typescript';

import { Availability, DeclarationState, EVIDENCE_SCOPE_TEST_BODY } from '../../core/evidence';

/**
 * Adapter-side alias for EVIDENCE_SCOPE_TEST_BODY (core is single source of truth).
 * Re-exported so adapters speak ANALYSIS_SCOPE without importing the core name, keeping
 * adapter->core dependency direction; value must stay identical to the core constant.
 */
export const ANALYSIS_SCOPE = EVIDENCE_SCOPE_TEST_BODY;

/**
 * A9 — the capability vocabulary MOVED to adapter ownership (task 12, ruling
 * #11): the VALUES live in the leaf `./capabilities`, and this re-export keeps
 * every existing import site (collector.ts, regex-assertion-count.ts, tests)
 * working unchanged. Same array objects as the contract instance publishes.
 */
export { SUPPORTED_ASSERTION_FORMS, SUPPORTED_FRAMEWORKS } from './capabilities';

/** SPEC:252 — collector identity published in every evidence record. */
export const ANALYZER_ID = 'typescript-jest-adapter';

/** Constant string (plan guardrail: no timestamps in output). */
export const COLLECTOR_VERSION = '0.1.0';

/** The single evidence type this adapter emits. */
export const EVIDENCE_ASSERTION_COUNT = 'assertion_count';

/** ADR-035 amendment 2026-11-18: gap-vocabulary sibling signal type (presence-and-count). */
export const EVIDENCE_UNESTABLISHED_ASSERTION = 'unestablished_assertion';

/** ADR-050 / ADR-035 amendment 2026-12-15: mock-interception gap-vocabulary signal (present-only). */
export const EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED = 'mock_interception_unverified';

/** Matcher name -> form ID. `rejects.toThrow` is handled separately (async form). */
export const ASSERTION_FORM_BY_MATCHER: Readonly<Record<string, string>> = {
  toBe: 'expect-to-be',
  toEqual: 'expect-to-equal',
  toBeTruthy: 'expect-to-be-truthy',
  toBeFalsy: 'expect-to-be-falsy',
  toThrow: 'expect-to-throw',
  toMatchSnapshot: 'expect-to-match-snapshot',
  toContain: 'expect-to-contain',
  toMatchObject: 'expect-to-match-object',
  toHaveBeenCalledTimes: 'expect-to-have-been-called-times',
  // Dogfood-gap-closure (council FROZEN FORM SET, 2026-11-22) — plain matchers.
  toBeUndefined: 'expect-to-be-undefined',
  toHaveProperty: 'expect-to-have-property',
  toBeDefined: 'expect-to-be-defined',
  toHaveLength: 'expect-to-have-length',
  toBeGreaterThan: 'expect-to-be-greater-than',
  toBeNull: 'expect-to-be-null',
  toMatch: 'expect-to-match',
  toHaveBeenCalled: 'expect-to-have-been-called',
  toHaveBeenCalledWith: 'expect-to-have-been-called-with',
  toMatchInlineSnapshot: 'expect-to-match-inline-snapshot',
  toBeGreaterThanOrEqual: 'expect-to-be-greater-than-or-equal',
  // Open item #1 — TS matcher recognition gap (192 rows, 55% of corpus INDETERMINATE).
  // Standard Jest/Vitest matchers not previously recognized.
  toBeLessThan: 'expect-to-be-less-than',
  toBeLessThanOrEqual: 'expect-to-be-less-than-or-equal',
  toBeCloseTo: 'expect-to-be-close-to',
  toBeInstanceOf: 'expect-to-be-instance-of',
  toStrictEqual: 'expect-to-strict-equal',
  toBeTypeOf: 'expect-to-be-type-of',
  toHaveBeenLastCalledWith: 'expect-to-have-been-last-called-with',
  toBeCalled: 'expect-to-have-been-called',
  toBeCalledWith: 'expect-to-have-been-called-with',
  toHaveBeenNthCalledWith: 'expect-to-have-been-nth-called-with',
  // toMatchObject already present (expect-to-match-object).
};

/**
 * Matcher name -> negated form ID, for the SYNC `expect(x).not.<matcher>()`
 * chain only (dogfood-gap-closure, council FROZEN FORM SET 2026-11-22). Async
 * `expect(p).rejects.not.<matcher>()` / `resolves.not.` are deferred to
 * milestone-2 and never reach this map (their `.not` receiver is not a direct
 * expect call — see `classifyForm`).
 */
export const ASSERTION_NEGATED_FORM_BY_MATCHER: Readonly<Record<string, string>> = {
  toBe: 'expect-not-to-be',
  toContain: 'expect-not-to-contain',
  toHaveProperty: 'expect-not-to-have-property',
  toBeNull: 'expect-not-to-be-null',
  toThrow: 'expect-not-to-throw',
  toHaveBeenCalled: 'expect-not-to-have-been-called',
  toBeCalled: 'expect-not-to-have-been-called',
  // Open item #1 — negated forms for newly recognized matchers.
  toBeLessThan: 'expect-not-to-be-less-than',
  toBeLessThanOrEqual: 'expect-not-to-be-less-than-or-equal',
  toBeCloseTo: 'expect-not-to-be-close-to',
  toBeInstanceOf: 'expect-not-to-be-instance-of',
  toStrictEqual: 'expect-not-to-strict-equal',
  toBeTypeOf: 'expect-not-to-be-type-of',
  // Negated called-with family (2026-12-28): toBeCalledWith aliases the same form ID.
  toHaveBeenCalledWith: 'expect-not-to-have-been-called-with',
  toBeCalledWith: 'expect-not-to-have-been-called-with',
  toHaveBeenNthCalledWith: 'expect-not-to-have-been-nth-called-with',
  toHaveBeenLastCalledWith: 'expect-not-to-have-been-last-called-with',
};

/**
 * Namespaces whose member calls are treated as an assertion API outside the
 * supported forms (fixture 3, e.g. `assert.equal(x, y)`). Documented heuristic:
 * an unsupported API NOT rooted at one of these names is not detected in
 * milestone-1 (known gap, docs/limitations.md).
 */
export const UNSUPPORTED_ASSERTION_NAMESPACES: readonly string[] = ['assert', 'chai', 'should'];

/**
 * Callee-name patterns treated as custom assertion helpers, i.e. a test
 * delegating its assertion to a function we cannot resolve (fixture 4, A1:
 * scope is `test-body`, cross-file helper resolution is out of scope).
 * A helper is recorded as an unsupported form with a reason, never silently
 * dropped — a zero count must not be manufactured from evidence we could not
 * classify (KickOff:72).
 */
export const CUSTOM_HELPER_NAME_PATTERNS: readonly RegExp[] = [/^expect[A-Z_]/, /assert/i];

/** Framework reported when the file imports no recognizable test framework. */
export const UNKNOWN_FRAMEWORK = 'unknown';

/** P1.3 SP2 — framework reported for bare-global declarations without `expect` (mocha-class). */
export const MOCHA_FRAMEWORK = 'mocha';

/**
 * Framework reported when the file imports TWO DIFFERENT frameworks. Reporting
 * a value outside SUPPORTED_FRAMEWORKS is the conservative resolution: a file
 * that both imports Jest and Vitest has no single framework, so it is
 * UNSUPPORTED rather than analyzed under whichever import happened to come
 * first (first-wins would silently pick a framework and then apply Jest
 * assertion semantics to code we did not establish runs under Jest).
 */
export const MIXED_FRAMEWORK = 'mixed';

/**
 * `@jest/*` subpaths that ship RUNTIME code — importing one of these proves the
 * module graph loads Jest at execution time. Verified by requiring each package
 * from jest@29.7.0 (`@jest/types` and `@jest/environment` resolve to an empty
 * 14-byte `'use strict';` stub and export nothing, so they are type-only).
 *
 * Anything else under `@jest/` — `@jest/types`, `@jest/environment`, and any
 * subpath not listed here — is NOT accepted as runtime evidence. An unrecognized
 * subpath resolves to UNKNOWN_FRAMEWORK (UNSUPPORTED), never to a guess.
 */
export const JEST_RUNTIME_SPECIFIERS: readonly string[] = [
  '@jest/console',
  '@jest/core',
  '@jest/expect',
  '@jest/expect-utils',
  '@jest/fake-timers',
  '@jest/globals',
  '@jest/reporters',
  '@jest/schemas',
  '@jest/source-map',
  '@jest/test-result',
  '@jest/test-sequencer',
  '@jest/transform',
];

/**
 * P1.3 — how `detectFramework` established the framework.
 *
 * `derived` is true ONLY when the framework was inferred from BARE-GLOBAL
 * identifier usage with no runtime framework import. That inference is a
 * DERIVED signal (src/core/evidence.ts `Provenance.DERIVED`), never a runtime
 * observation: Jest, Mocha, Chai and Vitest all expose the same bare
 * `describe`/`it`/`test`/`expect` globals, so the shape cannot be told apart
 * statically (docs/limitations.md §4). The collector publishes `framework` as
 * usual, but records the derivation honestly in the analysis capabilities and
 * the evidence reason (collector.ts).
 */
export interface FrameworkDetection {
  framework: string;
  derived: boolean;
}

/**
 * Identifiers that, when IMPORTED, are LOCAL bindings rather than globals. A
 * file that imports any of these never takes the P1.3 bare-global fallback:
 * `import { it } from 'mocha'` binds `it`, and `import type { it } from
 * 'vitest'` binds it too, so neither call is a bare global to be re-labelled
 * jest (case-10, case-26 unchanged).
 */
const BARE_GLOBAL_NAMES: readonly string[] = ['it', 'test', 'describe', 'expect'];

/**
 * Detect the test framework, plus whether the answer was DERIVED (P1.3).
 *
 * Runtime-evidence rules (unchanged, plan task 3):
 *   - only runtime imports count: a type-only declaration (`import type ...`,
 *     or a named-import list where every specifier is `type`) is erased before
 *     execution and proves nothing about the framework;
 *   - `jest` and the runtime `@jest/*` subpaths in JEST_RUNTIME_SPECIFIERS mean
 *     Jest; `vitest` and `vitest/*` mean Vitest; `bun:test` means Bun; every
 *     other specifier is ignored;
 *   - a member call `vi.<name>(...)` whose receiver is the BARE identifier `vi`
 *     is also a Vitest runtime signal (Option A, 2026-11-02), UNLESS `vi` is
 *     locally bound in the same file (declaration, parameter, function
 *     declaration, or import) — a local binding shadows the Vitest global, so
 *     the call is not runtime evidence (P1-18, docs/limitations.md §18);
 *   - two different frameworks in one file report MIXED_FRAMEWORK rather than
 *     first-wins.
 *
 * P1.3 adds ONE derived fallback, applied only when NO runtime import or `vi.*`
 * signal was found AND no `it`/`test`/`describe`/`expect` name is imported:
 * a file that declares a bare `it`/`test` call site AND calls bare `expect(...)`
 * is reported as `jest` with `derived: true`. This is a DERIVED signal, not a
 * runtime observation — bare globals cannot distinguish jest from mocha/chai/
 * jasmine (docs/limitations.md §4). The `expect(...)` requirement keeps a file
 * whose assertions live in an unsupported API (supertest `.expect(200)`, chai
 * `expect(x).to`) out of the jest fallback; those files instead land on the
 * `mocha`-derived branch below (SP2) rather than `unknown`.
 *
 * Returns UNKNOWN_FRAMEWORK when no runtime framework evidence is present. The
 * collector treats both UNKNOWN_FRAMEWORK and MIXED_FRAMEWORK as UNSUPPORTED:
 * those files are outside the declared framework scope rather than assumed to
 * be Jest.
 */
export function detectFrameworkDetail(sourceFile: ts.SourceFile): FrameworkDetection {
  const detected = new Set<string>();
  const importedNames = new Set<string>();
  let bareDeclaration = false;
  let bareExpect = false;
  let globalViCall = false;
  let localViBinding = false;

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      collectImportedNames(node, importedNames);
      if (!isTypeOnlyImport(node)) {
        const specifier = node.moduleSpecifier.text;
        if (specifier === 'vitest' || specifier.startsWith('vitest/')) {
          detected.add('vitest');
        } else if (specifier === 'jest' || JEST_RUNTIME_SPECIFIERS.includes(specifier)) {
          detected.add('jest');
        } else if (specifier === 'bun:test') {
          detected.add('bun');
        }
      }
    }
    if (isGlobalViMemberCall(node)) {
      globalViCall = true;
    }
    if (isLocalViBinding(node)) {
      localViBinding = true;
    }
    if (isBareTestDeclarationCall(node)) {
      bareDeclaration = true;
    }
    if (isBareExpectCall(node)) {
      bareExpect = true;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  // P1-18 — the `vi.*` signal counts only while `vi` is the global. A local
  // binding (declaration, parameter, function declaration) or an import binds
  // `vi` in the file, so the member call is a local call, not runtime evidence.
  // An imported `vi` from 'vitest'/'vitest/*' still detects vitest through the
  // import rule above; only the member-call fallback is suppressed.
  if (globalViCall && !localViBinding && !importedNames.has('vi')) {
    detected.add('vitest');
  }

  if (detected.size === 0) {
    const hasImportedBinding = BARE_GLOBAL_NAMES.some((name) => importedNames.has(name));
    if (bareDeclaration && bareExpect && !hasImportedBinding) {
      return { framework: 'jest', derived: true };
    }
    // Phase 6 SP2 — bare test declarations with NO expect calls: the assertion
    // surface is unknown (supertest/chai territory), so the honest derivation is
    // mocha-class, not jest. See limitations §4 + §22.
    if (bareDeclaration && !bareExpect && !hasImportedBinding) {
      return { framework: MOCHA_FRAMEWORK, derived: true };
    }
    return { framework: UNKNOWN_FRAMEWORK, derived: false };
  }
  if (detected.size > 1) {
    return { framework: MIXED_FRAMEWORK, derived: false };
  }
  // shortcut: Set of 1 — take the single entry without a redundant branch.
  return { framework: detected.values().next().value as string, derived: false };
}

/** Framework alone, as the pre-P1.3 signature. */
export function detectFramework(sourceFile: ts.SourceFile): string {
  return detectFrameworkDetail(sourceFile).framework;
}

/**
 * Names every identifier an import declaration binds — default, namespace and
 * named specifiers. A name bound here is a LOCAL binding, so a later call on it
 * is not a bare global (P1.3). Side-effect imports (`import 'x'`) bind nothing.
 */
function collectImportedNames(node: ts.ImportDeclaration, into: Set<string>): void {
  const clause = node.importClause;
  if (clause === undefined) {
    return;
  }
  if (clause.name !== undefined) {
    into.add(clause.name.text);
  }
  const bindings = clause.namedBindings;
  if (bindings === undefined) {
    return;
  }
  if (ts.isNamespaceImport(bindings)) {
    into.add(bindings.name.text);
    return;
  }
  for (const element of bindings.elements) {
    into.add(element.name.text);
  }
}

/**
 * True for a bare, FULLY-SUPPORTED test declaration call — `it(...)` or
 * `test(...)` with the identifier as the DIRECT callee.
 *
 * Modifier/chained forms (`it.each(t)(...)`, `test.concurrent.only(...)`) do
 * NOT trigger the derived fallback: their bodies are never scanned, so they are
 * reported as unsupported-form gaps and must not be the reason a file is
 * labelled jest. Requiring the fully-supported form keeps the fallback at the
 * exact declaration shape the collector can analyze (P1.3; conservative).
 */
function isBareTestDeclarationCall(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    TEST_DECLARATION_NAMES.includes(node.expression.text)
  );
}

/** True for a bare `expect(...)` call: the callee identifier itself is `expect` (P1.3). */
function isBareExpectCall(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect';
}

/**
 * True for a call `vi.<name>(...)` whose receiver is the BARE identifier `vi` —
 * the Vitest global exposed by `globals: true`. `obj.vi.fn()` (a property) and
 * `myvi.fn()` (a different identifier) do not match; a nested `vi.fn()` inside
 * a chain (`vi.fn().mockReturnValue(x)`) matches here because the visitor
 * descends into every node. This predicate is purely shape-based; the caller
 * applies the P1-18 local-binding guard before treating a match as a signal.
 */
function isGlobalViMemberCall(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'vi'
  );
}

/**
 * P1-18 — true when `node` DECLARES a local binding named `vi`, which shadows
 * the Vitest global for the whole file:
 *
 *   const|let|var vi = ...   (VariableDeclaration — also the `for ... of` and
 *                             `catch (vi)` forms, which reuse it)
 *   const { vi } = x         (BindingElement — destructured or param pattern)
 *   (vi) => ...  /  f(vi)    (Parameter)
 *   function vi() {}         (FunctionDeclaration)
 *
 * Whole-file, not per-scope — the same simplification `collectTestShadows`
 * documents: a local `vi` anywhere suppresses the `vi.*` signal for the file,
 * because a genuine Vitest global is never locally re-bound in one file. This
 * is deliberately NOT a scope analysis; class/enum declarations of `vi` stay
 * unsupported rather than widening it (P1-18, docs/limitations.md §18).
 */
function isLocalViBinding(node: ts.Node): boolean {
  if (ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isParameter(node)) {
    return ts.isIdentifier(node.name) && node.name.text === 'vi';
  }
  return ts.isFunctionDeclaration(node) && node.name?.text === 'vi';
}

/**
 * True when an import declaration is erased at compile time: `import type X
 * from 'y'` (clause-level) or `import { type X } from 'y'` where every named
 * specifier is type-only. A side-effect import (`import 'y'` — no clause) is a
 * runtime import and returns false.
 */
function isTypeOnlyImport(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) {
    return false;
  }
  if (clause.isTypeOnly) {
    return true;
  }
  const bindings = clause.namedBindings;
  if (bindings === undefined || !ts.isNamedImports(bindings)) {
    return false;
  }
  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly);
}

/** Strip `await` / parentheses so a whole assertion statement can be classified. */
function unwrap(node: ts.Node): ts.Node {
  if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isAsExpression(node)) {
    return unwrap(node.expression);
  }
  return node;
}

/**
 * Classify a recognized Jest assertion chain, or return null.
 *
 * Recognized shapes:
 *   expect(x).toBe(y) … (see ASSERTION_FORM_BY_MATCHER)
 *   await expect(p).rejects.toThrow()   -> 'expect-rejects-to-throw'
 *
 * `rejects.toBe` and `.not` chains are NOT in the A9 list of 7 forms, so they
 * return null and are recorded as unsupported forms by the collector — never
 * counted as an established assertion.
 */
/** Asymmetric matchers from Jest's matcher-utils; recognized by classifyForm as one supported form. */
const MATCHER_UTILS_HELPERS: ReadonlySet<string> = new Set([
  'any',
  'objectContaining',
  'arrayContaining',
  'stringContaining',
]);

/** Phase 6 SP3 — supertest/superagent HTTP assertion chains (corpus-verified: express).
 *  supertest forms are corpus-verified (express `test/res.sendStatus.js:13-18`);
 *  chai `expect().to.*` and node `assert` remain UNSUPPORTED namespaces (support.ts:67 unchanged).
 */
export const SUPERTEST_HTTP_METHODS: readonly string[] = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

/** Walk a member/call chain leftwards: property names outermost-first + the root node. */
function walkChain(expression: ts.Expression): { root: ts.Node; parts: string[] } {
  const parts: string[] = [];
  let cur: ts.Node = expression;
  while (ts.isPropertyAccessExpression(cur) || ts.isCallExpression(cur)) {
    if (ts.isPropertyAccessExpression(cur)) parts.push(cur.name.text);
    cur = cur.expression;
  }
  return { root: cur, parts };
}

/** Statement list of a scope-bearing node (block / source file / module / case), else null. */
function statementList(node: ts.Node): readonly ts.Statement[] | null {
  if (
    ts.isBlock(node) ||
    ts.isSourceFile(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseClause(node) ||
    ts.isDefaultClause(node)
  ) {
    return node.statements;
  }
  return null;
}

/** Initializer of the first `name` VariableDeclaration directly in a statement, else null. */
function declarationInitializer(statement: ts.Statement, name: string): ts.Expression | null {
  if (!ts.isVariableStatement(statement)) return null;
  for (const declaration of statement.declarationList.declarations) {
    if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
      return declaration.initializer ?? null;
    }
  }
  return null;
}

/**
 * C2/S binding resolution — resolve an identifier to the initializer of its
 * enclosing `VariableDeclaration`, nearest statement-list scope first. Local by
 * construction: only the closest Block/SourceFile/ModuleBlock/CaseClause scope
 * is scanned, so a same-named binding in an unrelated scope is never picked up.
 * Order guard: only declarations TEXTUALLY BEFORE the use site bind (a
 * use-before-declare forward reference is not the recognized shape — const TDZ /
 * var hoist are outside it). Returns null when no live declaration binds the name.
 */
export function findEnclosingInitializer(nameNode: ts.Identifier): ts.Expression | null {
  const name = nameNode.text;
  const usePos = nameNode.getStart();
  let scope: ts.Node | undefined = nameNode.parent;
  while (scope !== undefined) {
    const statements = statementList(scope);
    if (statements !== null) {
      for (const statement of statements) {
        if (statement.pos > usePos) break; // a later statement cannot bind the use
        if (statement.end > usePos) break; // this statement contains the use site
        const initializer = declarationInitializer(statement, name);
        if (initializer !== null) return initializer;
      }
    }
    scope = scope.parent;
  }
  return null;
}

/** True when the call's property chain contains an HTTP-method segment below a non-expect root. */
function isSupertestChain(node: ts.CallExpression): { chain: boolean; argCount: number } | null {
  const { root, parts } = walkChain(node.expression);
  if (ts.isIdentifier(root) && root.text === 'expect') return null; // jest-style root
  if (!parts.includes('expect')) return null;
  let verb = parts.some((p) => SUPERTEST_HTTP_METHODS.includes(p));
  if (!verb && ts.isIdentifier(root)) {
    // C2/S — a local variable whose INITIALIZER chain carries the HTTP verb
    // (express corpus `const test = request(app).post('/'); test.expect(413)`).
    const initializer = findEnclosingInitializer(root);
    verb = initializer !== null && walkChain(initializer).parts.some((p) => SUPERTEST_HTTP_METHODS.includes(p));
  }
  if (!verb) return null;
  return { chain: true, argCount: node.arguments.length };
}

/**
 * P3-18 (owner ruling #11) — chai + should.js assertion vocabulary.
 *
 * The mapped terminal methods are `equal` / `eql` (`eql` is the alias of
 * `equal` in chai and should.js); the fixed form-ID naming yields exactly one
 * form ID per namespace family: `chai-to-equal` / `should-to-equal`.
 * Other chai/should chains (be.true, have.nested.property, …) stay null
 * (unsupported-form gap) — never a fabricated count.
 */
const CHAI_SHOULD_EQUAL_METHODS: ReadonlySet<string> = new Set(['equal', 'eql']);
const CHAI_CHAIN_FIRST_SEGMENTS: ReadonlySet<string> = new Set(['to', 'be']);

/** Peel an assertion call chain to its root; segments are root-first (e.g. ['to','equal'] for `expect(x).to.equal(y)`). */
function peelAssertionChain(node: ts.Node): { root: ts.Node; segments: string[] } {
  let cur: ts.Node = node;
  if (ts.isCallExpression(cur)) cur = cur.expression;
  const collected: string[] = [];
  while (ts.isPropertyAccessExpression(cur)) {
    collected.push(cur.name.text);
    cur = cur.expression;
  }
  return { root: cur, segments: collected.reverse() };
}

/**
 * Classify a chai/should chain (P3-18). Recognized shapes:
 *   expect(x).to.equal(y)  -> 'chai-to-equal'
 *   expect(x).to.eql(y)    -> 'chai-to-equal'
 *   x.should.equal(y)      -> 'should-to-equal'
 *   x.should.eql(y)        -> 'should-to-equal'
 * Rejected (null = unsupported-form gap): `expect(x).to.be.true` (property,
 * no call), `expect(x).to.have.nested.property(y)`, `expect(x).foo.equal(y)`
 * (chai first segment not a chai chain word), `chai.expect(...)` (the `chai`
 * namespace stays in UNSUPPORTED_ASSERTION_NAMESPACES) and `should.equal(...)`.
 */
function classifyChaiShouldChain(node: ts.Node): string | null {
  if (!ts.isCallExpression(node)) return null;
  const { root, segments } = peelAssertionChain(node);
  // chai family: the chain is rooted at an `expect(...)` call.
  if (ts.isCallExpression(root) && isExpectCall(root)) {
    if (segments.length < 2) return null;
    if (!CHAI_CHAIN_FIRST_SEGMENTS.has(segments[0])) return null;
    if (!CHAI_SHOULD_EQUAL_METHODS.has(segments[segments.length - 1])) return null;
    return 'chai-to-equal';
  }
  // should.js family: a `.should` segment in the chain, equal/eql terminal.
  if (ts.isIdentifier(root) && segments.includes('should')) {
    if (!CHAI_SHOULD_EQUAL_METHODS.has(segments[segments.length - 1])) return null;
    return 'should-to-equal';
  }
  return null;
}

/**
 * P3-22 — resolve a computed matcher name from an element-access argument.
 * Only STRING-LITERAL initializers resolve (direct string literal, or an
 * identifier whose nearest in-scope initializer is a string literal). Other
 * computed forms (property access, calls, template non-literal, unknown
 * variables) return null and stay the documented §5 gap (unclassified).
 */
function resolveComputedMatcherName(arg: ts.Expression): string | null {
  if (ts.isStringLiteral(arg)) return arg.text;
  if (ts.isIdentifier(arg)) {
    const init = findEnclosingInitializer(arg);
    if (init !== null && ts.isStringLiteral(init)) return init.text;
  }
  return null;
}

export function classifyForm(node: ts.Node): string | null {
  const expression = unwrap(node);
  if (!ts.isCallExpression(expression)) {
    return null;
  }

  // SP3 — supertest/superagent HTTP assertion chains.
  const st = isSupertestChain(expression);
  if (st) return st.argCount >= 2 ? 'supertest-expect-body' : 'supertest-expect-status';

  const callee = expression.expression;
  let matcher: string;
  let receiver: ts.Expression;

  if (ts.isPropertyAccessExpression(callee)) {
    matcher = callee.name.text;
    receiver = callee.expression;
  } else if (ts.isElementAccessExpression(callee)) {
    const resolved = resolveComputedMatcherName(callee.argumentExpression);
    if (resolved === null) {
      // Unresolvable computed matcher — let chai/should path try, else null.
      return classifyChaiShouldChain(expression);
    }
    matcher = resolved;
    receiver = callee.expression;
  } else {
    return null;
  }

  // matcher-utils: expect.any/objectContaining/arrayContaining/stringContaining
  if (ts.isIdentifier(receiver) && receiver.text === 'expect' && MATCHER_UTILS_HELPERS.has(matcher)) {
    return 'expect-matcher-utils';
  }

  // async: expect(p).rejects.toThrow()
  const receiverExpr = receiver;
  if (
    ts.isPropertyAccessExpression(receiverExpr) &&
    receiverExpr.name.text === 'rejects' &&
    isExpectCall(receiverExpr.expression)
  ) {
    return matcher === 'toThrow' ? 'expect-rejects-to-throw' : null;
  }

  // async: expect(p).resolves.<matcher>() — resolves chains carry the full
  // matcher set (unlike rejects, which only supports toThrow in A9).
  if (
    ts.isPropertyAccessExpression(receiverExpr) &&
    receiverExpr.name.text === 'resolves' &&
    isExpectCall(receiverExpr.expression)
  ) {
    return ASSERTION_FORM_BY_MATCHER[matcher] ?? null;
  }

  // sync: expect(x).toBe(y)
  if (isExpectCall(receiverExpr)) {
    return ASSERTION_FORM_BY_MATCHER[matcher] ?? null;
  }

  // sync negation: expect(x).not.<matcher>() — a literal `.not` whose receiver
  // is a direct expect(...) call. Computed `.not` (element access) and the async
  // rejects/resolves chains (receiver is not an expect call) stay null.
  if (
    ts.isPropertyAccessExpression(receiverExpr) &&
    receiverExpr.name.text === 'not' &&
    isExpectCall(receiverExpr.expression)
  ) {
    return ASSERTION_NEGATED_FORM_BY_MATCHER[matcher] ?? null;
  }

  // P3-18 — chai/should chain forms (expect(x).to.equal(y) -> chai-to-equal,
  // x.should.equal(y) -> should-to-equal); other chai/should chains stay null
  // (unsupported-form gap).
  return classifyChaiShouldChain(expression);
}

/** True when the chain is rooted at an `expect(...)` call of any shape. */
export function isExpectChain(node: ts.Node): boolean {
  const expression = unwrap(node);
  if (!ts.isCallExpression(expression)) {
    return false;
  }
  const callee = expression.expression;
  if (ts.isElementAccessExpression(callee)) {
    return isExpectCall(callee.expression);
  }
  if (ts.isPropertyAccessExpression(callee)) {
    const receiver = callee.expression;
    if (isExpectCall(receiver)) {
      return true;
    }
    // matcher-utils helpers are rooted at the `expect` identifier.
    if (ts.isIdentifier(receiver) && receiver.text === 'expect' && MATCHER_UTILS_HELPERS.has(callee.name.text)) {
      return true;
    }
    return ts.isPropertyAccessExpression(receiver) && isExpectCall(receiver.expression);
  }
  return false;
}

function isExpectCall(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'expect';
}

/** Root identifier of a property-access callee, e.g. `assert` in `assert.equal`. */
export function rootIdentifier(node: ts.Node): string | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return null;
  }
  const receiver = node.expression.expression;
  return ts.isIdentifier(receiver) ? receiver.text : null;
}

/** True when the callee name looks like a custom assertion helper (fixture 4). */
export function looksLikeCustomHelper(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) {
    return false;
  }
  const name = node.expression.text;
  return CUSTOM_HELPER_NAME_PATTERNS.some((pattern) => pattern.test(name));
}

/* ------------------------------------------------------------------ *
 * F — test declarations
 * ------------------------------------------------------------------ */

/**
 * EVERY declaration-shaped callee is REPORTED, never silently omitted. Shapes:
 *   it(name, fn)               -> { root: 'it', modifier: null }
 *   it.each(t)(name, fn)       -> { root: 'it', modifier: 'each' }
 *   it.each`row` (name, fn)    -> { root: 'it', modifier: 'each' }
 *   it.skipIf(c)(name, fn)     -> { root: 'it', modifier: 'skipIf' }
 *   test.concurrent.only(...)   -> { root: 'test', modifier: 'concurrent.only' }
 *   (c ? it.skip : it)(...)     -> { root: 'it', modifier: 'conditional' }
 *   const t = it; t(...)        -> { root: 'it', modifier: 'aliased' }
 *   describe(name, fn)         -> null (not a test declaration)
 *
 * 'conditional' (WP3.4 defect 1, apollo-server index.test.ts:901) and
 * 'aliased' (WP3.4 defect 2, limitations.md §12, `const t = it`) are NOT
 * newly-supported forms — they yield the same unsupported-form gap as `each`,
 * so the construct is surfaced with a reason instead of disappearing.
 * 'conditional' is recognized only when BOTH branches resolve to a
 * test-declaration root (directly or through a verified in-file alias); when
 * the roots differ the name is `<then>/<else>.conditional`, and the gap
 * reason stays the definitive statement.
 *
 * A PropertyAccess chain is walked leftwards to its root Identifier and every
 * property joined into the modifier, so `test.concurrent.only` is recognized as
 * a test declaration rather than dropped for lack of a single-level match.
 *
 * An unknown ROOT returns null only when it does not resolve through the
 * verified in-file alias map (`collectTestAliases`): the alias path reports the
 * call through the file's own `const t = it` evidence, never a guess. This
 * mirror of the unknown-modifier behaviour is deliberate: both unknown roots
 * (via alias) and unknown modifiers on known roots are exactly the case the
 * caller has to surface rather than omit.
 */

/**
 * F — call roots recognized as test declarations. Recognizing the ROOT is what
 * lets an unsupported declaration be REPORTED instead of silently omitted: the
 * adapter does not need to enumerate every `it.*` modifier to notice that a
 * call sits in test-declaration territory.
 */
export const TEST_DECLARATION_NAMES: readonly string[] = ['it', 'test'];

/**
 * F — one test declaration's callee shape. `modifier` is null for the bare
 * `it(name, fn)` / `test(name, fn)` form, the ONLY declaration form the
 * collector fully supports. Every other modifier (`each`, `skip`, `only`,
 * `todo`, `failing`, `concurrent`, `skipIf`, `runIf`, or anything
 * unrecognized) yields a non-null modifier and is reported as not fully
 * supported — never dropped.
 */
export interface TestDeclaration {
  /** `it` or `test` — the recognized root. */
  root: string;
  /**
   * Property applied to the root, e.g. `each` in `it.each(t)(name, fn)`. A
   * chained form joins its properties with `.`, e.g. `concurrent.only` in
   * `test.concurrent.only(name, fn)`.
   */
  modifier: string | null;
}

/**
 * F — resolve an initializer-like expression to a test-declaration root.
 *
 * An Identifier resolves when it IS a test root (`it`/`test`) or is itself a
 * verified alias (chained alias, `const u = t` where `const t = it`); a
 * member access chain resolves through its root Identifier (`const s = it.skip`
 * resolves to the `it` root; `const q = t.skip` resolves through the alias
 * `t`). A shadowed root resolves to null (shadow wins over the name match,
 * mirroring classifyIdentifierCallee).
 */
function resolveAliasRoot(
  node: ts.Node,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): string | null {
  if (ts.isParenthesizedExpression(node)) {
    return resolveAliasRoot(node.expression, aliases, shadows);
  }
  if (ts.isIdentifier(node)) {
    if (shadows.has(node.text)) return null;
    if (TEST_DECLARATION_NAMES.includes(node.text)) return node.text;
    return aliases.get(node.text) ?? null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    let root: ts.Node = node;
    while (ts.isPropertyAccessExpression(root)) {
      root = root.expression;
    }
    if (!ts.isIdentifier(root)) return null;
    return resolveAliasRoot(root, aliases, shadows);
  }
  return null;
}

/** F — one pass over the file collecting alias bindings and shadow bindings. */
interface TestBindings {
  aliases: Map<string, string>;
  shadows: Set<string>;
}

function collectTestBindings(sourceFile: ts.SourceFile): TestBindings {
  const aliases = new Map<string, string>();
  const shadows = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const initializer = node.initializer;
      if (initializer !== undefined) {
        const root = resolveAliasRoot(initializer, aliases, shadows);
        if (root !== null) {
          aliases.set(node.name.text, root);
        } else {
          shadows.add(node.name.text);
        }
      }
    }
    // Reassignment with an initializer (`let t; t = it`). The `=` write is
    // a BinaryExpression with an EqualsToken operator in the TS AST.
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const root = resolveAliasRoot(node.right, aliases, shadows);
      if (root !== null) {
        aliases.set(node.left.text, root);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return { aliases, shadows };
}

/**
 * F — in-file test-declaration aliases, e.g. `const t = it`.
 *
 * Detected statically: a VariableDeclaration whose initializer resolves to
 * a test root, or an AssignmentExpression whose right side resolves to a
 * test root. Resolution follows the verified in-file evidence in source
 * order: an Identifier that IS a test root (`it`/`test`), an Identifier
 * that is itself a verified alias (chained alias, `const u = t` where
 * `const t = it`), or a member access chain rooted at a test root
 * (`const s = it.skip`). Reassignment with an initializer
 * (`let t; t = it`) binds the target the same way. `const` AND `let` are
 * both matched. The alias is VERIFIED in-file, not guessed, so
 * classifying a call on it does not widen the supported syntax — the call
 * is still reported as an unsupported form
 * (modifier 'aliased', gap 'aliased') because how the aliased declaration
 * runs cannot be established through the alias at this analysis level.
 *
 * Returns a map alias-name -> root ('it' | 'test'); empty when the file
 * declares none.
 */
export function collectTestAliases(sourceFile: ts.SourceFile): ReadonlyMap<string, string> {
  return collectTestBindings(sourceFile).aliases;
}

/**
 * F — in-file local bindings that SHADOW a test root name.
 *
 * Detected statically: a VariableDeclaration (`var`/`let`/`const`) whose
 * initializer is present but does NOT resolve to a test root (see
 * resolveAliasRoot). E.g. `var test = request(app).post('/')` shadows the
 * global `test`; `const it = somethingElse` shadows `it`; `const s = obj.method`
 * shadows `s`. A declaration with no initializer (`let t;`) does NOT shadow
 * here (no binding evidence at the declaration site).
 *
 * These names are the shadow set: when a call's root identifier is in it, the
 * root is treated as a LOCAL variable, not a test declaration root, so
 * classifyIdentifierCallee / classifyPropertyChainCallee return null.
 *
 * Deliberately NOT a scope analysis: whole-file binding names are collected,
 * not per-scope. Rationale: the corpus false positives are top-level `var test`
 * bindings inside `it(...)` bodies (express/test/express.json.js); a
 * whole-file shadow set kills them and cannot suppress a genuine global-root
 * declaration, because a genuine root is never locally re-bound in the same
 * file in the corpus patterns we guard. Per-scope refinement is documented as
 * the honest remainder.
 *
 * Complements collectTestAliases: aliases collect bindings whose initializer
 * resolves to a test root (directly, through a chained alias, or through a
 * member access chain rooted at a test root); shadows collect the rest.
 * A name in both cannot happen (the same initializer cannot be both). The
 * guard checks shadows first, so a contradictory re-binding is treated as
 * shadowed -> null.
 *
 * Returns a Set of binding names; empty when the file declares none.
 */
export function collectTestShadows(sourceFile: ts.SourceFile): ReadonlySet<string> {
  return collectTestBindings(sourceFile).shadows;
}

/**
 * F — classify a call's callee as a test declaration, or null when it is not.
 *
 * Every shape a Jest declaration takes is handled:
 *   it(name, fn)               -> { root: 'it', modifier: null }
 *   it.each(t)(name, fn)       -> { root: 'it', modifier: 'each' }
 *   it.each`row` (name, fn)    -> { root: 'it', modifier: 'each' }
 *   it.skipIf(c)(name, fn)     -> { root: 'it', modifier: 'skipIf' }
 *   test.concurrent.only(...)   -> { root: 'test', modifier: 'concurrent.only' }
 *   describe(name, fn)         -> null (not a test declaration)
 *
 * A PropertyAccess chain is walked leftwards to its root Identifier and every
 * property joined into the modifier, so `test.concurrent.only` is recognized as
 * a test declaration rather than dropped for lack of a single-level match.
 *
 * An unknown ROOT returns null unless it resolves through the verified in-file
 * alias map (WP3.4 defect 2 path, above); an unknown MODIFIER on a known root
 * never does. Callers must surface gaps, not omit the call.
 */

/** F — both-branches case: same root collapses, different roots join with '/'. */
function conditionalRoot(left: string | null, right: string | null): TestDeclaration | null {
  // WP3.4 defect 1 — a conditional callee is REPORTED ('conditional' modifier)
  // when BOTH branches resolve to a test-declaration root (directly or via a
  // verified in-file alias), never returned null: null would silently drop the
  // site and the file would read as COMPLETE / value 0 / KNOWN.
  if (left !== null && right !== null) {
    return { root: left === right ? left : `${left}/${right}`, modifier: 'conditional' };
  }
  // WP3.4 remediation — ONE branch resolves: partial evidence. Which
  // declaration runs is still not statically established, but one candidate
  // root is known, so the site is REPORTED with the conditional gap rather
  // than silently dropped. Neither branch resolving falls through to null.
  const one = left ?? right;
  return one !== null ? { root: one, modifier: 'conditional' } : null;
}

/** F — ConditionalExpression callee: resolve both branch roots. */
function classifyConditionalCallee(
  core: ts.ConditionalExpression,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): TestDeclaration | null {
  return conditionalRoot(branchRoot(core.whenTrue, aliases, shadows), branchRoot(core.whenFalse, aliases, shadows));
}

/** F — `&&`/`||` callee: resolve both operand roots (short-circuit gap, same 'conditional' modifier). */
function classifyBinaryCallee(
  core: ts.BinaryExpression,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): TestDeclaration | null {
  // WP3.4 remediation — a `&&`/`||` callee short-circuits to one operand; when
  // an operand carries test-root evidence the site is REPORTED with the
  // conditional gap (which operand runs is not statically established).
  return conditionalRoot(branchRoot(core.left, aliases, shadows), branchRoot(core.right, aliases, shadows));
}

/** F — plain identifier callee: direct name or verified in-file alias. */
function classifyIdentifierCallee(
  core: ts.Identifier,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): TestDeclaration | null {
  // T14 — a local binding shadows the test root: `var test = request(app)`
  // makes `test(...)` a local variable call, not a declaration. Shadow wins
  // over the name match (and over the alias map).
  if (shadows.has(core.text)) return null;
  if (TEST_DECLARATION_NAMES.includes(core.text)) return { root: core.text, modifier: null };
  // WP3.4 defect 2 — a verified in-file alias (`const t = it`, chained
  // alias `const u = t`, reassignment `let t; t = it`, member alias
  // `const s = it.skip`) is a test declaration detected through the alias
  // and reported with the unsupported-form gap (modifier 'aliased');
  // conservative, not widened support. An unresolved alias stays null.
  return aliases.has(core.text) ? { root: aliases.get(core.text) as string, modifier: 'aliased' } : null;
}

/** F — walk a PropertyAccess chain leftwards; modifier is the dot-joined tail. */
function classifyPropertyChainCallee(core: ts.Node, shadows: ReadonlySet<string>): TestDeclaration | null {
  // Walk the PropertyAccess chain leftwards to its root Identifier: in
  // `test.concurrent.only` the `.expression` is another PropertyAccess, so a
  // single-level check would see no identifier and return null — silently
  // omitting a real declaration instead of reporting it.
  const properties: string[] = [];
  let node: ts.Node = core;
  while (ts.isPropertyAccessExpression(node)) {
    properties.unshift(node.name.text);
    node = node.expression;
  }
  if (ts.isIdentifier(node) && TEST_DECLARATION_NAMES.includes(node.text)) {
    // T14 — `test.set` where `test` is a local var (supertest chain) is not a
    // declaration. Shadow wins over the name match.
    if (shadows.has(node.text)) return null;
    return { root: node.text, modifier: properties.join('.') };
  }
  return null;
}

/** F — true when the binary core is `&&` or `||`. */
function isShortCircuit(core: ts.Node): core is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(core) &&
    (core.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      core.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  );
}

export function classifyTestDeclaration(
  callee: ts.Node,
  aliases: ReadonlyMap<string, string> = new Map(),
  shadows: ReadonlySet<string> = new Set(),
): TestDeclaration | null {
  const core = calleeCore(callee);
  if (ts.isConditionalExpression(core)) return classifyConditionalCallee(core, aliases, shadows);
  if (isShortCircuit(core)) return classifyBinaryCallee(core, aliases, shadows);
  if (ts.isIdentifier(core)) return classifyIdentifierCallee(core, aliases, shadows);
  return classifyPropertyChainCallee(core, shadows);
}

/**
 * F — resolve one ConditionalExpression branch to a test-declaration root
 * (direct identifier, verified alias, or a property access chain rooted at
 * one, e.g. `it.skip`); parens are stripped first. Null when the branch has
 * no static root evidence.
 */
function branchRoot(node: ts.Node, aliases: ReadonlyMap<string, string>, shadows: ReadonlySet<string>): string | null {
  if (ts.isParenthesizedExpression(node)) {
    return branchRoot(node.expression, aliases, shadows);
  }
  if (ts.isIdentifier(node)) {
    // T14 — a shadowed root resolves to no declaration root (mirrors
    // classifyIdentifierCallee: shadow wins over the name match).
    if (shadows.has(node.text)) return null;
    if (TEST_DECLARATION_NAMES.includes(node.text)) {
      return node.text;
    }
    return aliases.get(node.text) ?? null;
  }
  if (ts.isPropertyAccessExpression(node)) {
    return branchRoot(node.expression, aliases, shadows);
  }
  return null;
}

/** Peel `f(x)`, f`x`, `p.x` and parentheses off a callee down to its access core. */
function calleeCore(node0: ts.Node): ts.Node {
  let node: ts.Node = node0;
  while (true) {
    if (ts.isCallExpression(node)) {
      node = node.expression;
      continue;
    }
    if (ts.isTaggedTemplateExpression(node)) {
      node = node.tag;
      continue;
    }
    if (ts.isParenthesizedExpression(node)) {
      node = node.expression;
      continue;
    }
    return node;
  }
}
/**
 * F — how far one test declaration could be analyzed. `none` means fully
 * understood; every other value is surfaced in the evidence reason, so a
 * declaration is never silently omitted (KickOff:72).
 *
 *   none              — bare `it`/`test` with an inline body; fully scanned.
 *   declaration-only  — no executable body (`it.todo('x')`); contributes nothing.
 *   unresolved-body   — a body argument exists but is not an inline function.
 *   unsupported-form  — a modifier form (`each`, `skip`, `only`, ...).
 *   conditional       — a conditional callee (`(c ? it.skip : it)(...)`); a
 *                       REPORTED construct, still not an established form
 *                       (WP3.4 defect 1).
 *   aliased           — a verified in-file alias call (`const t = it; t(...)`);
 *                       REPORTED, not established (WP3.4 defect 2, §12).
 */
export type DeclarationGap =
  'none' | 'declaration-only' | 'unresolved-body' | 'unsupported-form' | 'conditional' | 'aliased';

/** One `it`/`test` declaration site in the file. */
export interface DeclarationSite {
  declaration: TestDeclaration;
  /** The declaration call itself — the boundary another declaration's scan stops at. */
  node: ts.Node;
  /** Test name as written; '' when no argument provides one. */
  name: string;
  /** 1-based source line of the declaration call — the per-test identity key. */
  line: number;
  /** Inline callback body to scan, or null when there is none to scan. */
  body: ts.Node | null;
  gap: DeclarationGap;
  syntax: string;
  /**
   * WP3 plan task 1 (CT-INT-006, contract §3) — verbatim condition source for
   * a conditional declaration form: `it.skipIf(c)(...)` → `c`, `(c ? it.skip :
   * it)(...)` → the deciding expression as written. Absent for non-conditional
   * forms; preserved verbatim, never normalized or evaluated.
   */
  condition?: string;
  /**
   * T9 — how many times this declaration's body runs: the row count of a
   * statically countable `it.each`/`test.each` literal table, else 1. A
   * countable table multiplies the established assertion count (xN aggregation,
   * 7-researcher-notes (c)); every other site keeps 1, so no other count moves.
   */
  rowCount: number;
}

/**
 * A gap that cost us evidence: something inside the declaration may hold
 * assertions we could not count. A declaration-only form costs nothing — its
 * body provably does not exist — so it is reported without degrading coverage.
 */
export function isCapabilityGap(gap: DeclarationGap): boolean {
  return gap !== 'none' && gap !== 'declaration-only';
}

/** Human-readable name of a declaration: `it` or `it.each`. */
export function declarationName(declaration: TestDeclaration): string {
  return declaration.modifier === null ? declaration.root : `${declaration.root}.${declaration.modifier}`;
}

/**
 * WP3 plan task 1 (CT-INT-006, contract §3/§9) — the execution-state
 * classification of one declaration site, or `undefined` when the form is not
 * classified (ordinary `it(...)`; unmapped modifiers `each`/`failing`/
 * `concurrent`/unknown; `aliased`) — contract §9: no guessing, present-only.
 *
 * Gap (a) disposition (contract §6): a present state is directly observed from
 * source syntax, so it carries its own `availability: KNOWN`; the caller's
 * assertion-count record keeps its own count availability/coverage untouched.
 *
 * shortcut: no static condition evaluator exists in this repo, so every
 * conditional form is `conditional-uncertain` with `condition_evaluable: false`
 * (contract §3 default: uncertainty defaults to false). Upgrade only when a
 * fixture needs literal-`true` evaluation (contract §10 case-04).
 */
export function classifyDeclarationState(site: DeclarationSite): DeclarationState | undefined {
  const framework_form = declarationName(site.declaration);
  const base = { condition_evaluable: false, framework_form, availability: Availability.KNOWN } as const;
  switch (site.declaration.modifier) {
    case 'skip':
      return { ...base, classification: 'unconditional-skip' };
    case 'only':
      return { ...base, classification: 'focused' };
    case 'todo':
      return { ...base, classification: 'pending' };
    case 'skipIf':
    case 'runIf':
    case 'conditional':
      return site.condition !== undefined
        ? { ...base, classification: 'conditional-uncertain', condition: site.condition }
        : { ...base, classification: 'conditional-uncertain' };
    default:
      return undefined;
  }
}

/**
 * F — why a declaration is not fully analyzed; published in the reason.
 * 'conditional' and 'aliased' are REPORTED constructs (WP3.4 defects 1-2),
 * not newly supported forms — the gap says exactly what cannot be established.
 */
export function declarationGapReason(site: DeclarationSite): string {
  const name = declarationName(site.declaration);
  switch (site.gap) {
    case 'declaration-only':
      return `'${name}' declares no executable test body; it contributes no assertions`;
    case 'unresolved-body':
      return `'${name}' body is not an inline function; the collector cannot resolve or scan it`;
    case 'conditional':
      return `'${name}' is a conditional declaration (${site.syntax}); which declaration runs cannot be established statically`;
    case 'aliased':
      return `'${name}' is declared through a verified in-file test alias (${site.declaration.root}); the collector reports it without establishing how it runs`;
    default:
      return `'${name}' is not a supported test declaration form; how often its body runs cannot be established statically`;
  }
}

/**
 * T9 (7-researcher-notes (a)) + §6 — a STATICALLY COUNTABLE `each` table: an
 * ArrayExpression whose elements are, recursively, primitive literals
 * (string/number/boolean/null), a negative numeric literal, a parenthesized
 * form of those, a spread of a literal array, or a nested array of them.
 * Returns the row count, or null when the table is anything else — a call,
 * template literal or computed member is not enumerable without executing the
 * file, so it must keep the unsupported-form gap (docs/limitations.md §6).
 *
 * §6 identifier resolution: an identifier table binds ONLY to a same-file,
 * order-guarded VariableDeclaration whose initializer is a literal array
 * (findEnclosingInitializer — declarations textually before the use, nearest
 * enclosing statement list). `makeRows()` / templates / env-derived or any
 * non-literal initializer resolve to null here, so they keep the gap and are
 * never assigned a fabricated count.
 */
export function literalTableRows(table: ts.Expression | undefined): number | null {
  if (table === undefined) return null;
  let expr = unwrapParens(table);
  if (ts.isIdentifier(expr)) {
    const initializer = findEnclosingInitializer(expr);
    if (initializer === null) return null;
    expr = unwrapParens(initializer);
  }
  if (!ts.isArrayLiteralExpression(expr)) return null;
  return literalArrayLength(expr);
}

/** §6 — peel enclosing parentheses and `as` assertions (`as const`) one level at a time. */
function unwrapParens(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current)) {
    current = current.expression;
  }
  return current;
}

/**
 * §6 — row count of an array literal whose elements are all statically
 * literal; null as soon as one element is not (never a partial count).
 */
function literalArrayLength(array: ts.ArrayLiteralExpression): number | null {
  let count = 0;
  for (const element of array.elements) {
    if (ts.isSpreadElement(element)) {
      const spreadRows = spreadLiteralRows(element);
      if (spreadRows === null) return null;
      count += spreadRows;
    } else if (isLiteralTableCell(element)) {
      count += 1;
    } else {
      return null;
    }
  }
  return count;
}

/** §6 — a spread contributes rows only when its operand is a literal array (directly or via an in-file const). */
function spreadLiteralRows(spread: ts.SpreadElement): number | null {
  let operand = unwrapParens(spread.expression);
  if (ts.isIdentifier(operand)) {
    const initializer = findEnclosingInitializer(operand);
    if (initializer === null) return null;
    operand = unwrapParens(initializer);
  }
  return ts.isArrayLiteralExpression(operand) ? literalArrayLength(operand) : null;
}

/** §6 — one table cell: a primitive literal (optionally parenthesized or negative), or a nested literal array. */
function isLiteralTableCell(element: ts.Expression): boolean {
  const cell = unwrapParens(element);
  if (ts.isPrefixUnaryExpression(cell)) {
    // Negative numeric literal (`-2`); any other unary operator stays non-literal.
    return cell.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(cell.operand);
  }
  if (ts.isArrayLiteralExpression(cell)) {
    return literalArrayLength(cell) !== null;
  }
  return (
    ts.isStringLiteral(cell) ||
    ts.isNumericLiteral(cell) ||
    cell.kind === ts.SyntaxKind.TrueKeyword ||
    cell.kind === ts.SyntaxKind.FalseKeyword ||
    cell.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * T9 — the table argument of an `it.each`/`test.each` declaration. The
 * declaration node is the OUTER chained call (`it.each(table)(name, fn)`), so
 * the table sits one level down in `node.expression.arguments[0]`. The tagged
 * template form (``it.each`row`(name, fn)``) has no CallExpression there: its
 * rows come from interpolations, so it is never countable.
 */
function eachTableArgument(node: ts.CallExpression): ts.Expression | undefined {
  const callee = node.expression;
  return ts.isCallExpression(callee) ? callee.arguments[0] : undefined;
}

export function declarationSite(
  sourceFile: ts.SourceFile,
  node: ts.CallExpression,
  declaration: TestDeclaration,
): DeclarationSite {
  const callback = node.arguments.find(
    (argument): argument is ts.ArrowFunction | ts.FunctionExpression =>
      ts.isArrowFunction(argument) || ts.isFunctionExpression(argument),
  );
  // T9 — a countable literal `each` table closes the gap: the one shared
  // callback runs once per row, so the count is rows x assertions. An empty
  // table is NOT countable (jest rejects it; it runs nothing, so no row count is
  // established) and every non-literal table keeps 'unsupported-form'.
  const rows = declaration.modifier === 'each' ? literalTableRows(eachTableArgument(node)) : null;
  const countableRows = rows !== null && rows > 0 ? rows : null;
  // shortcut: the gap is fully determined by (has inline callback) x (has modifier).
  const gap: DeclarationGap =
    callback === undefined && node.arguments.length > 1
      ? 'unresolved-body'
      : callback === undefined
        ? 'declaration-only'
        : declaration.modifier === null || countableRows !== null
          ? 'none'
          : declaration.modifier === 'conditional'
            ? 'conditional'
            : declaration.modifier === 'aliased'
              ? 'aliased'
              : 'unsupported-form';
  // A concise arrow body is an expression, a braced one a Block — scanTestBody
  // takes either.
  return {
    declaration,
    node,
    name: declarationLabel(node.arguments[0], sourceFile),
    line: sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1,
    body: callback?.body ?? null,
    gap,
    syntax: shortText(sourceFile, node),
    condition: declarationCondition(declaration, node, sourceFile),
    rowCount: countableRows ?? 1,
  };
}

/**
 * WP3 plan task 1 (CT-INT-006, contract §3) — the verbatim condition source of
 * a conditional declaration form, or undefined for non-conditional forms:
 *   `it.skipIf(c)(name, fn)` / `it.runIf(c)(name, fn)` → the `skipIf`/`runIf`
 *     argument as written;
 *   `(c ? it.skip : it)(name, fn)` / `(c && it.skip)(name, fn)` → the deciding
 *     conditional/short-circuit expression as written (parens included).
 * Preserved verbatim, never normalized or evaluated (contract §3).
 */
function declarationCondition(
  declaration: TestDeclaration,
  node: ts.CallExpression,
  sourceFile: ts.SourceFile,
): string | undefined {
  if (declaration.modifier === 'skipIf' || declaration.modifier === 'runIf') {
    const callee = node.expression;
    const argument = ts.isCallExpression(callee) ? callee.arguments[0] : undefined;
    return argument?.getText(sourceFile);
  }
  if (declaration.modifier === 'conditional') {
    return node.expression.getText(sourceFile);
  }
  return undefined;
}

/** Test name: literal text when the first argument is a literal, else its source rendering. */
export function declarationLabel(argument: ts.Expression | undefined, sourceFile: ts.SourceFile): string {
  if (argument === undefined) {
    return '';
  }
  if (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument)) {
    return argument.text;
  }
  return shortText(sourceFile, argument);
}

/** One-line source rendering used inside reasons; truncated to stay bounded. */
export function shortText(sourceFile: ts.SourceFile, node: ts.Node): string {
  const text = node.getText(sourceFile).replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
}
