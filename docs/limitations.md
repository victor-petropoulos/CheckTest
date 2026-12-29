# Known Limitations

This document lists the intentional product boundaries. Each is a documented known limitation, not a bug.

Report/verdict semantics live in [docs/evaluation-model.md](evaluation-model.md) and the authoritative docs/product-contract.md; the evaluation lifecycle and reporting map live in [docs/architecture.md](architecture.md). This page lists limitations only and does not restate their schemas.

---

## 1. No Control-Flow Analysis

The collector does not perform control-flow analysis that establishes execution (reachability, branch conditions, exception paths). It only recognizes unestablished patterns per the straight-line definition (E). Loops get one narrow exception: the D1 recognizers perform static loop analysis as **candidate supply** only (§35) — they never set `established` or a verdict on their own.

Since the 2026-12-08 follow-up (ADR-048 amendment; cross-reference §35), an identifier-loop (an identifier or member-expression loop) backed by a preceding straight-line strict size assertion is established via the DIRECT-tier `execution_proof` record (provenance `DIRECT`, `source_tier: 'direct-static-size'`); the honest remainder (callbacks, Python comprehensions, conditional/aliased compound callees, G2/G3 index-for and for-in member forms) stays unestablished.

- Assertion after an unconditional `return`/`throw` in the same block.
- Assertion inside a nested callback (arrow function, function expression, or function declaration nested in the test body).
- Assertion inside a control-flow construct (`if`/`else`, loop, `try`/`catch`/`finally`, `switch`, `do`, labeled statement).
- Assertion inside a modifier test declaration (`each`, `skip`, `only`, `todo`, `failing`, `concurrent`, `skipIf`, `runIf`, or unrecognized modifier).

Conditional returns (`if (x) return;`) and early returns in nested blocks do not end the straight-line region — only a top-level unconditional `return`/`throw` does — so an assertion after such a return stays at top level and is treated as established. Assertions **inside** `try`/`catch`/`finally` blocks are recognized but **not established** (nested-block reason, rule 3). Loop-nested assertions are recognized but **not established** (nested-block reason, rule 3), except an identifier-loop backed by a preceding straight-line strict size assertion, which is established via the DIRECT tier (cross-reference §35). Labeled breaks are not analyzed.

**Source:** `src/adapters/typescript/collector.ts` (`isControlFlow`), `src/adapters/typescript/collector.ts` (`scanTestBody` — the six straight-line rules), `docs/supported-syntax.md` (Straight-Line Body section).

---

## 2. No Cross-File Helper Resolution

Custom assertion helpers (e.g., `expectValidUser(id)`) are recognized by name pattern (`/^expect[A-Z_]/` or `/assert/i`) and reported as **unsupported forms** with reason `custom assertion helper is out of the declared test-body scope`. The helper body in another file is never read or analyzed.

**Helper implementation available in-scope:** This case — where the helper is defined in the same file and thus technically in scope — is **DEFERRED** under the declared `test-body` scope decision. The product does not analyze helper bodies even when they are in-file (fixture 4 `expectValidUser` is in-file yet recorded unsupported). `CT-INT-004` is registered and `ACTIVE` today, but it is an unclassified-construct reporter (count > 0 → `INDETERMINATE`, listing the collector's reasons) — it does not own helper-resolution semantics, which still do not exist.

**Future note:** An in-file helper heuristic may be added (resolve helpers defined in the same file), but cross-file resolution remains out of scope.

**Cross-reference:** The product ships same-file Python custom-assertion-helper detection — calls are counted and classified (`countAsserts` in `src/adapters/python/collector.ts`; verbatim reason `custom assertion helper call` via `CUSTOM_HELPER_REASON` in `src/adapters/python/support.ts`), but cross-file/conftest helper resolution remains out of scope — see [§45](#45-python-custom-assertion-helper-detection-same-file-calls-and-same-file-helper-bodies).

**Source:** `src/adapters/typescript/support.ts` (`CUSTOM_HELPER_NAME_PATTERNS`), `src/adapters/typescript/collector.ts` (`looksLikeCustomHelper` handling), `src/adapters/typescript/collector.ts` (`custom_helper_resolution: UNAVAILABLE` in `capabilitiesOf`).

---

## 3. No Runtime I/O

The test file is **never executed**. No dynamic analysis, no test runs, no runtime values. `runtime_execution` capability is always `UNAVAILABLE`.

**Source:** `src/adapters/typescript/collector.ts` (`capabilitiesOf` — `runtime_execution: UNAVAILABLE`).

---

## 4. Supported Frameworks (Jest, Vitest, Mocha, Bun) — Runtime Allowlist, Type-Only Skip, Derived Bare-Globals, Mixed→UNSUPPORTED

- Only **runtime** imports from `jest` or the 12 `@jest/*` subpaths in `JEST_RUNTIME_SPECIFIERS` (verified to ship runtime code) are accepted as Jest.
- Type-only imports (`import type ...` or all-type named imports) are ignored — they prove nothing about the runtime framework.
- **Bare-global derived fallback.** When a file has **no** runtime framework import and **no** local binding of `it`/`test`/`describe`/`expect`, the collector reports `jest` for the bare-global test shape: at least one bare, **fully-supported** `it(...)`/`test(...)` call site **and** a bare `expect(...)` call. This is a **DERIVED** signal, not a runtime observation. The derivation is published honestly via `framework_detection: PARTIAL` and the inference named in the `assertion_count` reason; the `assertion_count` record's own provenance stays `DIRECT` (the `DERIVED` provenance value exists only in the test-only regex stub).
  - **Only the bare declaration form counts.** Modifier/chained declarations (`it.each(t)(...)`, `test.concurrent.only(...)`) do **not** trigger the fallback: their bodies are not scanned and are reported as unsupported-form gaps, so they must never be the reason a file is labelled `jest`.
  - **Bare globals cannot distinguish frameworks.** Jest, Mocha, Chai, Jasmine and Vitest share the same bare `describe`/`it`/`test`/`expect` globals, so a file derived as `jest` may actually run under Mocha or Chai. The label is an inference, not proof.
  - **Assertions are counted only when the matcher matches `SUPPORTED_ASSERTION_FORMS`.** An unmapped chai/should chain (e.g. `expect(x).to.be.true`) is not a supported matcher → recorded as an unclassified construct → `PARTIAL` → `INDETERMINATE`, never a fabricated zero. The mapped chai `expect(x).to.equal(y)` / `to.eql(y)` and should.js `.should.equal(...)` / `.should.eql(...)` forms are supported (form IDs `chai-to-equal` / `should-to-equal`).
  - **Supertest-chain files with bare declarations are mocha-derived, not UNSUPPORTED.** A file whose assertions are all supertest fluent chains (`.expect(200)`) but whose declarations are bare `describe`/`it`/`test` globals takes the mocha-class derivation and is analyzed — `case-30-bare-global-without-expect`'s golden pins `SUCCESS` / value 1 / `COMPLETE` / PASS. A file with no bare declaration shape at all still falls through to `UNKNOWN_FRAMEWORK`/`UNSUPPORTED`, so an assertion the collector cannot see is never read as a proved zero-assertion `FAIL`.
  - **An imported name suppresses the fallback.** `import { it } from 'mocha'` and `import type { it } from 'vitest'` bind the identifier locally, so neither call is a bare global — case-10 and case-26 stay `UNSUPPORTED`.
  - Still `UNKNOWN_FRAMEWORK`/`UNSUPPORTED`: a custom runner (`defineIntegrationTestSuite`), or a setup/module file with no `it`/`test` declaration (e.g. `expect.extend` only). A bare-declaration file with **no** bare `expect(` is **not** in this bucket — it takes the mocha-class derivation (§22).
  - **Corollary :** a teardown/globals file whose **only** vitest import is type-only reports `unknown` when that type-only import binds the test identifiers (`import type { it } from "vitest"`, case-26 — the binding makes `it` local). An earlier report expecting `framework: "vitest"` for such files was over-claiming. Without a bound identifier, a bare-global shape now takes the DERIVED `jest` fallback described above (e.g. a `import type { Mock } from "vitest"` file that also declares bare `it`/`expect`); it is no longer forced to `unknown`.
- Files importing two different frameworks (e.g., Jest + Vitest) → `MIXED_FRAMEWORK` → `UNSUPPORTED` (not first-wins).
- Mocha, Jasmine, Playwright Test, etc., imported explicitly are `UNSUPPORTED`. Vitest is supported. `bun:test` imports are accepted as Bun (`detectFrameworkDetail` `bun:test` branch in `src/adapters/typescript/support.ts`; framework `bun`, `derived: false`).
- **Zero new mappings.** The §4 proposed signal list resolves to zero new mappings: no new specifier→framework mappings and no heuristics; the allowlist (`SUPPORTED_FRAMEWORKS` in `src/adapters/typescript/capabilities.ts`) stays intact and the mixed→`MIXED_FRAMEWORK`→`UNSUPPORTED` and derived bare-global paths are unchanged (zero src change). The 7 unknown-framework files in the corpus are 5 Playwright UI specs outside the §31 declared boundary and 2 helper-only files that assert nothing by design (§31); no corpus demand for new inference.

**Source:** `src/adapters/typescript/capabilities.ts` (`SUPPORTED_FRAMEWORKS`), `src/adapters/typescript/support.ts` (`detectFrameworkDetail`, `detectFramework`, `BARE_GLOBAL_NAMES`, `collectImportedNames`, `isBareTestDeclarationCall`, `isBareExpectCall`, `isTypeOnlyImport`), `src/adapters/typescript/collector.ts` (`FRAMEWORK_DERIVED_REASON`, unsupported-envelope build on non-supported frameworks), fixtures `case-10-unsupported-framework`, `case-15-mixed-framework`, `case-26-vitest-no-runtime-import`, `case-29-bare-global-jest`, `case-30-bare-global-without-expect`.

---

## 5. Computed Matchers → Partial Coverage

`expect(x)[matcher]` where the matcher name is computed resolves only when the name is a string literal (a direct string literal, or an identifier whose nearest in-scope initializer is a string literal). String-literal-resolvable computed matchers now resolve: `const m = 'toBe'; expect(x)[m](1)` counts, and a computed `.not[m]` with a resolvable literal maps to the negated form (via `ASSERTION_NEGATED_FORM_BY_MATCHER`). Non-literal computed (call, property access, template) stays the documented gap.

**Source:** `src/adapters/typescript/collector.ts` (element access on the expect chain), `src/adapters/typescript/support.ts` (`classifyForm` — the element-access branch consults `resolveComputedMatcherName` → `findEnclosingInitializer` (string-literal initializers only); unresolved computed matchers return null).

---

## 6. `test.each` / `it.each` / `it.todo` — Literal Tables Counted, the Rest Reported (F)

An `each` table is **statically countable** when the table argument is an `ArrayExpression` whose elements are, recursively, primitive literals (string / number / boolean / null), negative numeric literals, parenthesized forms of those, a spread of a literal array, or nested arrays of them — no calls, template literals or computed members (`literalTableRows`, `isLiteralTableCell`, `src/adapters/typescript/support.ts`). An identifier table (`it.each(rows)`) also counts when it resolves to a **same-file, order-guarded `const` whose initializer is a literal array** (`findEnclosingInitializer`, `src/adapters/typescript/support.ts`); anything else that an identifier resolves to keeps the gap. A TypeScript `as const` assertion is a **transparent wrapper**: `unwrapParens` in `src/adapters/typescript/support.ts` peels the `AsExpression` to its underlying expression before the array check, so `it.each([1, 2] as const)` and `it.each(rows as const)` are countable exactly as their unwrapped forms, while `it.each(makeRows() as const)` unwraps to the call `makeRows()` and keeps the `unsupported-form` gap — `as const` does not make a non-literal table countable. Such a declaration has **no gap**: its one shared callback runs once per row, so its established count is `rows x straight-line assertion count`, reported `KNOWN` / `COMPLETE`, with the file-level aggregate summing the same product across declarations. One `TestScopeResult` per declaration site is kept (an aggregate `xN` value, not one record per row), so the test id and report shapes are unchanged.

Everything else stays detected-but-not-analyzed:

- **Non-literal tables** (`it.each(makeRows())`, a spread of a non-literal operand, a template expression, a computed member, an identifier whose initializer is a call/template/env-derived value or is declared after the use, or a non-literal expression wrapped in `as const` such as `it.each(makeRows() as const)`) and the **tagged-template form** (``it.each`row ${n}` ``) keep the `unsupported-form` gap: the row count is not statically enumerable without executing the file. An **empty** literal table (`it.each([])`) is also not counted — jest rejects it and it runs nothing. `as const` is transparent only over a countable literal table; it does not make a non-literal table countable.
- **Other modifier forms** (`skip`, `only`, `failing`, `concurrent`, `skipIf`, `runIf`, unrecognized, chained) and **non-inline bodies** (`it('name', helperFn)`) are unchanged: detected, reported as "not fully supported", never counted.
- A countable table whose callback body is **not straight-line** reports only its established assertions (multiplied by rows) under `PARTIAL` coverage — `availability: UNKNOWN`, never a fabricated `rows x 0`.

Assertions inside a gapped declaration are still not counted toward `assertion_count`. A declaration-only form (`it.todo`) does not degrade **file-level** coverage because its body provably does not exist; its own per-declaration record is still `UNAVAILABLE` / `availability: UNKNOWN` (see §11).

**Source:** `src/adapters/typescript/support.ts` (`literalTableRows`, `isLiteralTableCell`, `literalArrayLength`, `spreadLiteralRows`, `findEnclosingInitializer`, `unwrapParens`, `eachTableArgument`, `declarationSite` — gap + `rowCount`, `TEST_DECLARATION_NAMES`, `classifyTestDeclaration`), `src/adapters/typescript/collector.ts` (`findTestDeclarations`, file-level xN aggregate, `testScopeResult` — per-declaration `value`/`availability`, `coverageReason`).

---

## 7. Unsupported-Assertion Allowlist Heuristic

Namespaces `assert`, `chai`, `should` are recognized as unsupported assertion APIs (recorded with reason). A member call whose namespace root matches the custom-helper name vocabulary (`CUSTOM_HELPER_NAME_PATTERNS` in `src/adapters/typescript/support.ts`) but is not one of those recognized namespaces — e.g. `customAssert.equal(x, y)` — is now recorded as an unclassified-construct signal by `describeAssertion` in `src/adapters/typescript/collector.ts` (form null → per-declaration `unclassified_constructs` → CT-INT-004 reports INDETERMINATE) instead of being silently dropped. A file with no real recognized assertion plus such a call therefore lands INDETERMINATE, never FAIL; with real recognized assertions present it behaves exactly as any other unclassified construct does.

Remaining gap: the detection is a narrow heuristic, intentionally so to avoid false positives. A call whose namespace root is outside that vocabulary (e.g. `util.verify(x, y)`), or whose receiver is not a plain identifier (e.g. `a.b.verify(x, y)`), is still dropped with no evidence record — it never fabricates an assertion count, and it is still reported only as absent evidence.

**Source:** `src/adapters/typescript/support.ts` (`UNSUPPORTED_ASSERTION_NAMESPACES`, `CUSTOM_HELPER_NAME_PATTERNS`), `src/adapters/typescript/collector.ts` (`describeAssertion`, `rootIdentifier`), `src/rules/ct-int-004.ts` (`CT_INT_004.local_decision`).

---

## 8. Regex Stub Is a Stub (Fixture 13)

The conflicting-evidence fixture (case-13) uses a **regex-based stub provider** (`regexAssertionCount` in `src/adapters/typescript/regex-assertion-count.ts`) that counts `expect` calls inside comments. This is an intentional test-only mechanism to produce a deterministic conflict; it is not a general comment-analysis feature.

The counter is a **test-only fixture input, never an authoritative producer**: no `src/` module imports `regexAssertionCount` itself (the module stays in use via its separate `classifyFormStrength` export), only the fixture tests import the counter, and its `DERIVED` record never reaches a production run. The stub self-reports `PARTIAL` coverage under its own distinct source id (`REGEX_STUB_SOURCE`), so it cannot over-claim. Real comment-aware counting is not a missing feature: comments are not executable code, so the collector correctly never counts `expect` occurrences inside them, and no comment-aware counting exists by design.

**Source:** `tests/integration/fixtures.test.ts` (fixture 13 setup).

---

## 9. No Cross-Test Flow Analysis

The collector and engine analyze each test declaration in isolation. No dataflow, control-flow, or state flow is tracked across test boundaries:

- A variable assigned in test A is not visible to test B
- A mock setup in test A does not carry to test B
- Shared `beforeEach`/`afterEach` hooks are not analyzed (out of declared `test-body` scope)
- No test-order dependency detection

This is intentional: the declared scope is `test-body` only, and per-test evidence isolation requires that a conflict on test A never alters test B's verdict.

**Source:** `src/adapters/typescript/collector.ts` (each declaration site scanned independently), `src/core/evaluation.ts` (`evaluateTests` runs `decide` per scope independently), `docs/supported-syntax.md` (Per-Test Evidence Granularity section).

---

## 10. Per-Test Framework Detection Impossible

Framework detection is **file-scoped only** because ES module imports are at the module level, not per declaration. A file importing Jest + Vitest is `MIXED_FRAMEWORK` → `UNSUPPORTED` and emits **no per-test records** (a per-test PASS on an unsupported file would be the over-claim rejected).

Per-test framework detection would require either:

- Runtime execution (out of scope, §3)
- Static analysis of which framework's globals each test uses (heuristic, not deterministic)

**Source:** `src/adapters/typescript/support.ts` (`detectFramework` runs once per file), `src/adapters/typescript/collector.ts` (an unsupported framework returns an envelope with NO `tests` field at all), `src/reporters/json.ts` (the consequence: an absent `tests` field yields no per-test scope).

### Declared per-file framework override

The file-scoped detection above can be bypassed by a **declared identity input**: the `--framework <name>` CLI flag and the top-level `frameworkOverride` config key (sitting next to `rules`/`sourceRevision`). Both are additive and OFF by default; with neither set, output is byte-identical to detection-only behavior.

- **Resolution order:** explicit override (`--framework` beats the config key, mirroring `--source-revision` vs `sourceRevision`) > manifest-declared provenance (`manifestFramework`, recorded as before — it never re-labels `framework`) > `detectFrameworkDetail` (supplies `framework` when no override is declared).
- **Declared, not heuristic:** the override is a declared identity — no runtime execution, no per-test inference. Per-test framework detection (above) remains impossible and out of scope.
- **Mixed interaction:** with NO override a mixed file stays `MIXED_FRAMEWORK` → `UNSUPPORTED` with no per-test records (unchanged); a declared override wins over mixed detection and the file is analyzed as the declared framework.
- **Fail-closed:** a declared value outside the supported framework list flows through the collector's existing unsupported path (`framework '<value>' is outside the supported framework list [...]`, no `tests` field) — never a guess. A non-string config value is rejected by `parseConfig` as `invalid --config: 'frameworkOverride' must be a string`, the same shape check `sourceRevision` gets.
- **No envelope change:** the override rides the existing `framework` report key (schemaVersion stays 0.6, no new key). A declared framework is not derived, so the derived-framework reason note and the `framework_detection: PARTIAL` capability are not emitted for it.

**Source:** `USAGE`/`parseArgs`/`collectAnalysisWithEvidence` in `src/cli.ts` (the `--framework` flag and flag-beats-config threading), `parseJsonTopLevel`/`parseConfig` in `src/core/config.ts` (the `frameworkOverride` key and its string shape check), `AdapterOptions.frameworkOverride` in `src/adapters/adapter.ts`, `collectAnalysis` in `src/adapters/typescript/collector.ts` (resolution ahead of `detectFrameworkDetail`, `unsupported` fail-closed path), `detectFrameworkDetail` in `src/adapters/typescript/support.ts`, `resolveManifestFramework` in `src/cli.ts` (manifest provenance tier), `tests/cli-framework-override.test.ts`, `tests/adapters/collector.test.ts` (override/mixed/negative-control pins), `tests/core/config.test.ts` (key shape pins).

---

## 11. Unestablishable Declarations Never FAIL

The five declaration gap forms (`declaration-only` / `unresolved-body` / `unsupported-form` / `conditional` / `aliased`) each produce a per-test record with `availability: UNKNOWN` and **can never produce a FAIL verdict**:

- `declaration-only` (`it.todo`): no body exists → nothing to count → `availability: UNKNOWN` (no value recorded, coverage `UNAVAILABLE`) — a zero is never asserted, so no violation can be claimed
- `unresolved-body` (`it('name', helperFn)`): body is an identifier reference → `availability: UNKNOWN` → rule's `unknown_evidence_policy` (default INDETERMINATE)
- `unsupported-form` (`it.each` over a non-literal/tagged-template table, modifiers, chained):
- `conditional` (`(c ? it.skip : it)(...)` ): which declaration runs cannot be established statically → `availability: UNKNOWN` → `unknown_evidence_policy`
- `aliased` (`const t = it; t(...)` ): how the aliased declaration runs is not established at this analysis level → `availability: UNKNOWN` → `unknown_evidence_policy`

Conservative rule enforced in `evaluateRule` step 5 (availability guard): `availability !== KNOWN` → `unknown_evidence_policy` → INDETERMINATE. A zero count from an unestablishable body is **never** read as meaningful and turned into FAIL (applied per test: "zero not meaningful unless COMPLETE+supported").

**Source:** `src/adapters/typescript/support.ts` (`declarationSite` gap classification, `declarationGapReason`), `src/adapters/typescript/collector.ts` (gap → `PARTIAL`/`UNAVAILABLE` coverage mapping and the value/availability pair), `src/core/evaluation.ts` (step-5 availability guard in `decide`), `docs/supported-syntax.md` (Five Declaration Gaps table).

This section previously claimed `availability: KNOWN` for `declaration-only`. That was wrong for the per-declaration record: a gap forces `coverage.status: UNAVAILABLE` and leaves `value` undefined (`src/adapters/typescript/collector.ts`, gap mapping), so the declaration is `UNKNOWN`, never `KNOWN`-zero. Corrected above.

The **file-level aggregate** for a file whose only gaps are declaration-only does remain `COMPLETE`/`KNOWN` — a different scope, documented separately at `docs/supported-syntax.md` (the file-level-aggregate scope note directly above the aggregate table). The two scopes do not necessarily agree; reading one as the other was the confusion this section corrects. `docs/supported-syntax.md` already stated both correctly and is unchanged.

---

## 12. Dynamically Constructed Declarations

This section previously said aliased declarations are "not detected" and can produce an unjustified FAIL. That silent drop is FIXED — conservatively, not by broadening support.

Detection is by **root identifier**: a call is a fully supported test declaration only when its callee peels down to the literal identifier `it` or `test` (`src/adapters/typescript/support.ts`, `classifyTestDeclaration`). The construct forms are now **reported with a declaration gap** (all are unsupported-form-class gaps: no value, `availability: UNKNOWN` → INDETERMINATE via `unknown_evidence_policy` — never FAIL):

```ts
// 1. Conditional declaration (apollo-server corpus example;
//    external artifact — not in repo).
//    Both branches resolvable OR only one branch resolving to a root:
(process.env.X ? it.skip : it)('maybe',  => {
  expect(1).toBe(1);
});
(c ? it : helper)('x',  => {
  expect(1).toBe(1);
});
//  -> gap 'conditional': which declaration runs cannot be established statically.

// 2. Compound callee via && / ||. One or both operands
//    resolving to a test root:
(flag && it.skip)('y',  => {
  expect(1).toBe(1);
});
(cond || it)('z',  => {
  expect(1).toBe(1);
});
//  -> gap 'conditional': which operand runs cannot be established statically.

// 3. Verified in-file alias (fixture case-21). `const` AND
//    `let` declarations are detected — the initializer is the same static
//    in-file evidence either way (e.g. `let t = it` reports identically):
const t = it; // alias verified statically in-file
t('dynamic',  => {
  expect(1).toBe(1);
});
//  -> gap 'aliased': the collector reports the declaration through the alias
//     without establishing how it runs.
// 4. Chained / reassigned aliases. `const u = t` where `const t = it`
//    and `let t; t = it` bind through the same verified in-file alias
//    evidence (the alias scan covers AssignmentExpression initializers too):
const t = it;
const u = t;
u('dynamic',  => {
  expect(1).toBe(1);
});
let r;
r = test;
r('dynamic-reassign',  => {
  expect(1).toBe(1);
});
//  -> gap 'aliased': same as the direct alias above.
// 5. Member aliases. A member access chain rooted at a test root
//    (`const s = it.skip`) binds the alias through its root; the call
//    `s('dynamic', fn)` is reported as an 'aliased' gap (same
//    unsupported-form class).
const s = it.skip;
s('dynamic',  => {
  expect(1).toBe(1);
});
```

The file-level aggregate no longer reads `COMPLETE`/`value 0`/`KNOWN` for such a file: the reported declaration is a capability gap (`isCapabilityGap`, `collector.ts`), so the file is `PARTIAL` with a reason and CT-INT-001 yields **INDETERMINATE**, not the unjustified FAIL described below.

**Still NOT detected (documented boundary, unchanged):**

- computed callees whose root is not statically a literal identifier — `it[prop]`, `obj[prop]`, `getFn` — and member expressions rooted at a non-`it`/`test` identifier (`const s = obj.method` then `s(...)`; `const fat = it` only matches the exact `const x = it|test` form),
- ternary/binary compound callees where NEITHER side resolves to a test root (e.g. `(c ? helper : other)(...)`) — silently dropped, no test-root evidence.

Chained aliases (`const u = t`), aliased members (`const s = it.skip`) and reassignment with an initializer (`let t; t = it`) ARE detected (see the code block above); a reassignment to a non-root (`t = helper`) binds no alias.

**Regression coverage:** `tests/adapters/collector.test.ts` (declaration boundary coverage describe: conditional + aliased + compound-callee tests, historically red before the fix) and `case-21-dynamic-declaration` (golden updated FAIL → INDETERMINATE, the contract correction) / `case-22-conditional-declaration` / `case-23-compound-callee` (new fixtures); `tests/adapters/support.test.ts` pins the alias dataflow (`collectTestAliases`/`collectTestShadows`) for those alias shapes (transitive, member alias, reassignment) and the computed-callee negative controls.

**Source:** `src/adapters/typescript/support.ts` (`collectTestAliases`, `classifyTestDeclaration` — conditional-callee and alias-map paths, `calleeCore` paren peel; also defines `DeclarationGap` with the `'conditional'`/`'aliased'` members, `declarationSite`, `declarationGapReason`, `isCapabilityGap`), `src/adapters/typescript/collector.ts` (imports those support symbols; applies body-scan gating), `src/core/evaluation.ts` (`decide` — step 5 availability guard), `src/rules/ct-int-001.ts` (thresholds — unchanged).

---

## 13. Provenance Reachability Is Documented and Tested

The evidence model distinguishes three provenance values (`src/core/evidence.ts`, `Provenance` enum). Provenance identifies WHERE a value came from — not how certain it is.

| Provenance | Meaning                                                             | Reachable                                           | Producer                                                                                                                                                             |
| ---------- | ------------------------------------------------------------------- | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIRECT`   | value observed by the AST collector itself                          | YES                                                 | `src/adapters/typescript/collector.ts` (failed scan, unsupported framework, file-level aggregate record, per-declaration record — 7 `Provenance.DIRECT` assignments) |
| `DERIVED`  | value derived from another signal (e.g., regex scan of source text) | YES — test stub only                                | `src/adapters/typescript/regex-assertion-count.ts` (`Provenance.DERIVED` in the stub)                                                                                |
| `EXTERNAL` | value from an external tool/provider (coverage, mutation, runtime)  | YES — file-level (and per-declaration for coverage) | `src/providers/coverage.ts` and `src/providers/mutation.ts` (`Provenance.EXTERNAL` producers; file-level scope, coverage also per-declaration by line-range overlap) |

`DIRECT` is produced at 7 sites in `collector.ts`. `DERIVED` exists only as the fixture-13 regex stub (`regex-assertion-count.ts`); no `src/` module imports the stub function. `EXTERNAL` is produced by the coverage provider (`src/providers/coverage.ts`, §14) and the mutation provider (`src/providers/mutation.ts`, §19); both attach file-level records, and coverage additionally attaches per-declaration records by line-range overlap with a declaration `location`.

**Consequence:** reachability is exercised by tests today, not merely documented: the `Provenance` enum is pinned and the factory→published-record path is pinned for all three values — a record built by `makeEvidenceRecord` (`src/core/evidence.ts`) carries its `provenance` into the JSON the reporter emits, with `provider`/`provider_version`/`source_revision` present only when `provenance === EXTERNAL` (`tests/core/evidence.test.ts`, §13 reachability describe); the `DERIVED` stub is asserted (`tests/adapters/collector.test.ts`), `EXTERNAL` runs through the CLI (`tests/cli-coverage.test.ts`) and the external-evidence conformance suite, and `DIRECT` appears in conformance goldens. That test pins the record→report link only: producer-side reachability (which collector/provider sites assign each value) stays covered by the suites named in Source below, not by the §13 test. No fake producer is built to make `EXTERNAL` reachable. `EXTERNAL` provenance fields are added (optional `provider`, `provider_version`, `source_revision`), present only when `provenance === EXTERNAL`; real producers exist as of §14 (coverage) and §19 (mutation). §13 and §14 no longer contradict: §13 states provenance-level reachability (EXTERNAL reachable today via those providers, file-level scope with an additional per-declaration pass for coverage), and §14/§19 describe provider behavior. Missing/unreadable/malformed/stale reports yield explicit UNKNOWN records with a reason rather than zero (§14, §19).

**Source:** `src/core/evidence.ts` (`Provenance` enum), `src/adapters/typescript/collector.ts` (the 7 `Provenance.DIRECT` producers), `src/adapters/typescript/regex-assertion-count.ts` (`Provenance.DERIVED` producer), `src/providers/coverage.ts` (`applyCoverageReport`, per-declaration attribution), `src/providers/mutation.ts` (`applyMutationReport`, file-level only); tests: `tests/core/evidence.test.ts`, `tests/adapters/collector.test.ts`, `tests/cli-coverage.test.ts`, `tests/conformance/external-evidence.conformance.test.ts`.

---

## 14. External Coverage Provider

`EvidenceRecord` carries optional provenance fields `provider`, `provider_version`, and `source_revision`, meaningful only when `provenance === EXTERNAL`. A producer now exists: `src/providers/coverage.ts` (`parseCoverageReport`) reads an Istanbul (primary) or c8 (secondary) JSON report from disk and emits `line_coverage` records with `provenance: EXTERNAL` plus provider identity/version/revision. File-level coverage attaches to `AnalysisOutput.evidence`; per-declaration coverage is attributed by line-range overlap with declaration locations and attaches to `TestScopeResult.evidence`; these records now carry `location` { file, line } naming the test file and declaration line (advisory records for mapped coverage stay location-less).

Missing/unreadable/malformed/unsupported reports do NOT crash and never read as zero coverage: they yield empty records or explicit UNKNOWN records with a reason. A stale or mismatched `source_revision` versus the analyzed revision yields UNKNOWN records (reason records the mismatch) instead of a definitive result. External evidence is opt-in via `--coverage-report <path>`; with no flag, existing rules behave exactly as before.

**Report-level reasons.** A recognized-shape coverage report that yields zero usable records emits one of two report-level reasons, not per-record reasons: `'coverage report contained no file entries'` when the report matched a recognized shape but held no file entries (truly empty, case (a)), or `'coverage report contained no mappable file entries'` when a recognized istanbul-shape report's entries exist but map to no usable records (foreign/shape-mismatched, case (b)).

**Asymmetry.** c8 and vitest-shapeA inputs with unusable entries instead produce per-record unknown/malformed reasons (`'missing or invalid statementMap/s coverage entry'`) and a per-subject `'no coverage data for <file>'` via `applyCoverageReport` — not the report-level (b) string; only istanbul can reach case (b)'s non-empty-keys-but-zero-records path.

Historical (superseded): CT-COV-001 (`src/rules/ct-cov-001.ts`) consumed `line_coverage` evidence and was registered with `status: 'draft'` (ADR-030). Activated by ADR-031: `status: 'active'` (`src/rules/ct-cov-001.ts`, `RuleStatus.ACTIVE`). Active semantics: when coverage is explicitly mapped via `--coverage-map <from>=<to>` (repeatable CLI flag, `--coverage-map` in `src/cli.ts`), the rule evaluates the mapped production file only — subject-level value = `countCoveredLines(mappedFile)` when evidence is `KNOWN`+`COMPLETE` → `PASS` if `>= 1`, `FAIL` if `<= 0`; per-declaration records are advisory (reason: "per-declaration attribution not supported for mapped coverage") and yield `INDETERMINATE`. Without a mapping, unmapped exact-match subject records stay the raw line array (not thresholdable at subject level) → `INDETERMINATE`. Missing / non-`COMPLETE` evidence → `INDETERMINATE`. A missing report produces an `UNKNOWN` record and therefore `INDETERMINATE`, never `FAIL`. Existing rules that do not require `line_coverage` (including CT-INT-001) are unaffected and keep their normal verdicts. See decision record 030 (draft rules produce no verdicts; amended by ADR-031) and ADR-031 (CT-COV-001: active-file-level mapped coverage semantics).

Setup: run your coverage tool to produce a JSON report (Istanbul-style `{ "covered": { "/abs/file.js": [null|1, ...] } }`), then invoke `checktest --test <file> --coverage-report <report.json> [--coverage-map <from>=<to>]`.

**Mapping limitations (user-asserted linkage, not per-test causality):**

- Mapping is a user-declared assertion that `<from>` (the analyzed test-file path) corresponds to `<to>` (the production file exercised by some test run); it does not establish which declaration caused coverage or prove any causal link between a specific test body and the covered lines.
- File-level PASS/FAIL is driven solely by the mapped production file's covered-line count; per-declaration attribution remains advisory only — every declaration record carries the same mapped-file result plus a reason marking it non-attributed.
- If no `--coverage-map` flags the tested file, the subject-level record stays the raw line array; CT-COV-001 cannot threshold that and returns `INDETERMINATE` (no verdict). The rule therefore requires an explicit mapping to emit anything other than INDETERMINATE.
- ADR-031 rollback criterion: if mapped verdicts prove unsound in corpus runs, set `status: 'deprecated'` (registry supports it) rather than reverting to draft.

**Per-test-run mode (opt-in, ADR-032):** a coverage report can be attested as a single-test-file run via the opt-in `--per-test-run` flag (`CoverageReportOptions.per_test_run`, parsed at the CLI/config layer). The claim stays file-level; with mapping + `KNOWN` + `COMPLETE` + explicit source revision, per-declaration records become numeric under the claim "the mapped production file was exercised in the run of this test file". A mapped-pair contradiction (unrelated report entries `PARTIAL`) only prepends a `veto-WARN:` reason and never gates the verdict. Revision-less reports stay `INDETERMINATE`; per-test-run numeric attribution is reached via explicit source-revision declaration / programmatic corpus harness.

**Python mapped coverage (ADR-038, shipped):** the Python adapter applies the same mapped-coverage semantics for `--coverage-report` + `--coverage-map` (coverage.py JSON / lcov) as the TypeScript provider — the claim is file-level evidence linkage, not per-test causality. Mapped semantics are numeric only when the mapping is present with `KNOWN`+`COMPLETE` evidence and `--per-test-run` attestation; without `--per-test-run`, mapped declarations stay `INDETERMINATE`. Reason strings (verbatim, `src/adapters/python/collector.ts`): `coverage evidence mapped to <to>`, `no coverage data for <to>`, `coverage map supplied without --per-test-run attestation; mapped semantics not applied`, `coverage evidence from a run scoped to <testFile>`. See the coverage provider landscape for per-test attribution and format-parser ownership.

**Source:** `src/providers/coverage.ts`, `src/cli.ts` (`--coverage-report`), `src/core/evidence.ts` (EvidenceRecord), `src/reporters/json.ts`.

### 14.1 `--source-revision <rev>` — explicit coverage-report revision declaration (1.6.0)

The `--source-revision <rev>` CLI flag (and the top-level `sourceRevision` config key) lets a caller declare the revision a coverage report was produced against. The declaration flows to the coverage provider as `source_revision` and is compared against the analyzed revision (git HEAD, injected unchanged as `analyzedRevision`); precedence is `declaredRevision = options.sourceRevision ?? options.config?.sourceRevision` at `src/cli.ts`.

- **Mapped pair, declared revision == analyzed revision**: freshness is **KNOWN** (evidence `availability: KNOWN`, `source_revision` echoes the declared rev). This is the only path that yields a definitive coverage freshness result. [`tests/cli-source-revision.test.ts` case A]
- **Declared revision != analyzed revision**: the pre-existing mismatch path is unchanged → `UNAVAILABLE`/`UNKNOWN` with a reason recording the mismatch; verdict `INDETERMINATE`. [`case C`]
- **Revision-less (no `--source-revision`, no config `sourceRevision`)**: stays **INDETERMINATE** via the `keep_guard`. The declared ruling adopted `keep_guard`; revision-less reports remain `UNAVAILABLE`/`UNKNOWN` and never yield a KNOWN freshness claim. [`case B`]
- **`sourceRevision` in `--config`**: this is an **input selection**, not evidence semantics (§21 discipline). It feeds the same provider input as the CLI flag; precedence is CLI flag > config `sourceRevision` > auto-detect-HEAD (`analyzedRevision` injection, unchanged). Config `sourceRevision` does not relax any evidence guard and cannot manufacture a KNOWN claim. [`case D`, `case D2`]
- **No coverage evidence**: the flag is inert — output identical to a no-flag run; `source_revision` is not emitted. [`case E`]

**Policy decision — revision-mismatch handling: `keep_guard`.** The shipped default is now pinned as policy, not just as behavior. Two arms: (a) a revision-less report (no `--source-revision`, no config `sourceRevision`) yields `UNKNOWN`/`UNAVAILABLE` freshness carrying a reason and verdict `INDETERMINATE`; (b) a declared revision that mismatches the analyzed revision yields `UNAVAILABLE`/`UNKNOWN` with a reason recording the mismatch and verdict `INDETERMINATE`. Neither arm may ever read as a fabricated zero. Auto-revision (silently adopting the report's revision as analyzed) was considered and rejected; widening this policy in any direction requires an ADR. Source: `src/providers/coverage.ts` (`freshnessReason`, `makeIstanbulRecord` availability guard), `tests/cli-source-revision.test.ts` (§14 keep_guard policy pins, cases A–E).

**Source:** `src/cli.ts` (`--source-revision` parse + `declaredRevision` precedence in `runAnalysis`), `src/core/config.ts` (`CheckTestConfig.sourceRevision` field + parse validation), `tests/cli-source-revision.test.ts` (cases A–E), `docs/limitations.md §21` (evidence semantics immutable).

---

## 15. Dist-freshness rule

Every corpus/CLI run MUST run `npm run build` first.
Stale `dist/` caused silent pre-fix results (historical incident; not re-verifiable from the current tree). The build output is the
oracle for corpus analyses, CLI runs and gate artifacts; verify with `npm run build` exit 0 before each such run.

**Enforcement (current):** the CI workflow's build step (`.github/workflows/ci.yml`, step `npm run build`) runs before its `npm test` step and its smoke-CLI step (`node dist/src/cli.js`); the `pretest` script (`package.json`, `scripts`) runs `npm run build` before every `npm test`, which covers the test phase of the `gate` script (`package.json`); `prepublishOnly` (`package.json`, `scripts`) builds before `npm publish`; and the two corpus suites named in Source rebuild themselves when `dist/` is missing or older than `src/`. The incident above stays a documented historical claim: it is not re-verifiable from the current tree and is not asserted as a current state.

**Source:** `bin/checktest.js` (requires `../dist/src/cli.js`), `.gitignore` (`dist/`), `tests/integration/goldens.test.ts` and `tests/integration/python-slice-corpus.test.ts` (both run `npm run build` before the corpus run).

---

## 16. Gate base semantics

Repo-process contract note: this section documents checkchange gate semantics — a repository process contract, not a CheckTest product limitation. checkchange gate evaluates branch deltas vs `--base`. A clean master has no
delta, so `gate: NOT_EVALUATED` with `changedFunctions: []` is correct semantics
and `exit 0` (oracle: `npm run gate` raw JSON excerpt — "gate": "NOT_EVALUATED",
"changedFunctions": [], exit 0 on master). The WARN-blocks-merge invariant applies
at merge time, not on master. No delta means no changed functions to gate against.

Update (checkchange 0.5.0): docs-only diffs now report
`analysisStatus: "UNSUPPORTED"` with `gateReason: "no-supported-file-extensions"`
and `completeness: "INCOMPLETE"` alongside `gate: NOT_EVALUATED` — the reason is
now explicit instead of implicit. Exit code remains 0; semantics unchanged. (This repository resolves the checkchange version at runtime via `scripts/gate-checkchange.sh` — called from the `package.json` gate script and `.github/workflows/ci.yml`; no hardcoded version pin. Set `CHECKCHANGE_VERSION` to pin a version for a run. The historical `0.5.0` update label above is retained.)

**Source:** `npx checkchange check --base <ref>` output semantics; `docs/ci-contract.md`; `.github/workflows/ci.yml` (gate-key handling).

## Rule finding locations

`RuleFinding` (and the serialized `ruleResults[]` entries) now carry an optional
`location: { file, line, column? }` copied from the evidence record that produced
the verdict, appended last in construction order. It is present only when that
record has a location; it is never fabricated. Line-only precision remains: no
producer currently populates `column`. Unsupported/failed subjects and coverage
records still provide file-level identity at best. This directly addresses the
first gap (rule findings had no direct location).

## 17. SARIF output

`--format sarif` emits a SARIF 2.1.0 log (`src/reporters/sarif.ts`); `--format
json` remains the default and is byte-unchanged. Known limitations of the SARIF
output:

- **Locations are line-only, and a test-scoped result carries its TEST's position.**
  A result that belongs to a test declares that test in `results[].properties.testId`
  and reports the location the test id encodes
  (`<file>#<declaration>@<line>:<index>` -> `artifactLocation.uri` = the file,
  `region.startLine` = the declaration line), so a SARIF consumer can attribute
  the verdict to the exact declaration . A
  subject-level result (no test) keeps the finding's own source location (the
  evidence record that produced the verdict has one — e.g. an assertion-bearing
  test) and gets NO `locations` key when it has none; no position is fabricated.
  No producer populates `column` today (documented gap). `physicalLocation`
  emits `region.startColumn` only when `location.column` is defined (a real
  span); with no column the key is absent — a column of `0` is never fabricated,
  and no real-span column source exists yet.
- **Coverage records lack a location in SARIF output.** The SARIF reporter
  (`src/reporters/sarif.ts`) does not serialize evidence records, so coverage
  evidence carries no `location` there. JSON output now carries `location` on
  provider per-declaration records (file-level records stay keyed by file, with
  no `location`).
- **UNSUPPORTED/FAILED are diagnostics, not findings.** An UNSUPPORTED or FAILED
  analysis state is recorded at `runs[0].properties`
  (`analysisStatus`/`evaluationStatus`/`completeness`), never emitted as a
  synthetic SARIF result . A FAILED analysis yields an empty
  `results[]`; an UNSUPPORTED analysis keeps its genuine INDETERMINATE rule
  finding, which is a real verdict, not a stand-in for the state.
- **Severity is not conflated with result.** `level` is derived from the rule
  RESULT alone via the documented table (FAIL→`warning`, INDETERMINATE→`note`,
  PASS/N/A→`none`). SARIF 2.1.0 has no `info` level, so an INDETERMINATE verdict
  maps to `note` rather than an out-of-enum value. The rule's own declared
  severity is recorded separately at
  `runs[0].tool.driver.rules[].properties.severity`, and the raw result at
  `results[].properties.result`.
- **Validation is full JSON-schema (ajv, SARIF 2.1.0).** The SARIF contract test
  validates the committed goldens (`case-24`, `case-25`, `case-26`,
  `k15-fail`) and generated logs against the vendored official SARIF 2.1.0
  draft-07 schema (`tests/reporters/fixtures/sarif-2.1.0.schema.json`, fetched
  from json.schemastore.org) with zero violations, using `ajv` as a
  devDependency only — it is never a runtime import. The lighter structural
  assertions are kept alongside as a fast sanity check.

- **JSON↔SARIF field asymmetry is intentional.** JSON is the envelope format: per-test records live in `testResults[]` (`serializeFindings`/`serializeEvidence` in `src/reporters/json.ts`) with the aggregate `summary`, and every `ruleResults[]` entry carries `ruleStatus` (`serializeFinding` in `src/reporters/json.ts`); JSON has no rule descriptor. SARIF has no `testResults[]`: findings are `runs[0].results[]`, the test id rides at `results[].properties.testId` (`serializeResult` in `src/reporters/sarif.ts`), and rule lifecycle status lives on the rule descriptor at `runs[0].tool.driver.rules[].properties.status` (`src/reporters/sarif.ts`, with `deprecatedSince` there when present). Analysis/evaluation state is top-level in JSON (`src/reporters/json.ts`) but `runs[0].properties` in SARIF (`src/reporters/sarif.ts`). Both formats DO serialize `evidenceStrength` today: JSON on evidence records and on findings, SARIF on result properties (§24.4).

A representative byte-exact golden lives at
`tests/reporters/fixtures/case-24.sarif.json` (generated from the real collector
over case-24); the fixture root is normalized to `<fixture-root>` so the golden is
machine-portable.

This extends this to FULL-FILE byte-exact regression goldens for BOTH
formats, driven by the real CLI. `tests/integration/goldens.test.ts` spawns
`node dist/src/cli.js` over three pinned cases — PASS (case-24-vitest-standard),
FAIL (case-27-k15-describe-fail, the K-15 describe-wrapped zero-assertion shape)
and INDETERMINATE (case-25-vitest-aliased) — and asserts exact string equality
(never a deep compare) against `tests/reporters/fixtures/{case-24,k15-fail,case-25}
{,.sarif}.json`. Each case is run twice to re-assert determinism. The
`sample.expected.json` sidecars under `` stay a PROJECTED
SUBSET; the goldens are the full-file regression layer that a schema change
can no longer slip past. `dist/` is gitignored, so the suite builds the CLI in
`beforeAll`.

- **Multi-rule runs emit one SARIF run per rule (additive).** Repeating `--rule`
  makes the JSON report gain an additive `rules` array (one
  `{ rule, ruleResults, summary }` entry per named rule) while its top-level
  `ruleResults`/`summary` mirror the **first named rule** — not an aggregate
  across rules. In SARIF, a multi-rule run emits one entry in `runs[]` per named
  rule, in named order, each carrying its own `tool.driver.rules` descriptor,
  run `properties` and `results`; the existing single-rule one-run log is
  byte-identical (single-rule goldens unchanged). Single-file scope only (one
  `--test`); multi-file is deferred.

**Source:** `src/reporters/sarif.ts` (`SARIF_LEVEL_BY_RESULT`, `TEST_ID_LOCATION`, `identityLocation` — location precedence, never fabricated; `toSarif`, `toSarifRuns`), `src/cli.ts` (`FORMAT_JSON` default; SARIF branch in `serializeReport`), `tests/reporters/sarif.test.ts` (version `2.1.0` + schema-URI pins; ajv full-schema validation zero-violation pins), fixture `tests/reporters/fixtures/case-24.sarif.json`, schema `tests/reporters/fixtures/sarif-2.1.0.schema.json`.

## 18. Global `vi.*` Is a Heuristic Vitest Signal

Vitest's `globals: true` config exposes `vi` on the global scope, so a globals-enabled
test file can call `vi.fn`, `vi.mock`, etc. with **no** `vitest` import. To avoid
reporting those files as `UNKNOWN_FRAMEWORK` → `UNSUPPORTED`, `detectFramework` now
treats a member call `vi.<name>(...)` on the **bare identifier** `vi` as a Vitest
runtime signal.

This is a documented heuristic, not proof:

- It only fires for the exact receiver identifier `vi`. `obj.vi.fn` (a property),
  `myvi.fn` (a longer identifier) and `vi` (a non-member call) do **not** count.
- A **local** in-file binding of `vi` is a non-signal, matching the imported-binding
  suppression: `const`/`let`/`var vi = ...`, a parameter named `vi`, a `catch (vi)`
  clause binding, a `for (const vi of ...)` / `for (const vi in ...)` loop variable, a
  destructured `const { vi } = x`, a local `function vi() {}`, or an import. A
  `vi.<name>(...)` call on such a binding is **not** reported as Vitest. The guard is
  whole-file, not per-scope, so a local `vi` anywhere suppresses the signal for that file — the
  conservative direction (`UNKNOWN_FRAMEWORK` → `UNSUPPORTED`, never a mislabel).
  Declaration forms it does not model stay gaps: `class vi {}`, `enum vi`, and
  per-scope shadowing.
- A Vitest file that imports **nothing** and uses **no** `vi.*` call still reports
  `UNKNOWN_FRAMEWORK` → `UNSUPPORTED`. There is no other runtime evidence to detect.
- A Jest import plus `vi.*` usage reports `MIXED_FRAMEWORK` (two frameworks), not
  first-wins.

**Source:** `src/adapters/typescript/support.ts` (`detectFrameworkDetail`,
`isGlobalViMemberCall`, `isLocalViBinding`),
`tests/adapters/support.test.ts` (detectFramework `vi` cases),
`case-28-global-vi` (fixture 28).

## 19. External Mutation Provider — Parse-Only, File-Level

`src/providers/mutation.ts` (`parseMutationReport` / `applyMutationReport`) reads a
**Stryker** mutation-testing report (schema v1/v2) from disk and emits file-level
`mutation_score` records with `provenance: EXTERNAL` plus `provider`,
`provider_version` and `source_revision`. It is **parse-only**: it never runs Stryker
and never rebuilds a mutation engine .

Known limitations:

- **No declaration attribution.** A Stryker report keys mutants by source file and
  says nothing about individual test declarations. Mutation evidence is therefore
  attached only to `AnalysisOutput.evidence`; no `TestScopeResult` is decorated
  (roadmap: `docs/Development_Roadmap.md` — "Do not assume file-level evidence is test-level evidence").
- **File-level surfacing in `ruleResults`.** The file-level CT-MUT-001 verdict
  appears in `ruleResults` as an entry with no `test_id` and is counted in
  `summary.total`; mutation evidence stays file-level (no per-declaration
  attribution — see the bullet above). This raises `summary.total` by 1 on
  mutation-report runs.
- **CT-MUT-001 now consumes `mutation_score`.** `src/rules/ct-mut-001.ts` declares `required_evidence: ['mutation_score']` with a fixed `MUTATION_THRESHOLD = 0.5`. A supplied report triggers PASS/FAIL/INDETERMINATE — not just an additive record. Missing / unreadable / malformed / zero-valid / revision-mismatched reports yield UNKNOWN → INDETERMINATE (never FAIL; "no report ≠ zero mutants") and are documented fully at `docs/rules/ct-mut-001-contract.md`.
- **Missing ≠ zero.** A missing, unreadable, malformed, or unsupported report (no
  `files` key, wrong/absent `schemaVersion`) yields an explicit `UNKNOWN` record with
  a reason. It is never read as a mutation score of zero (roadmap: `docs/Development_Roadmap.md`).
- **Stale ≠ definitive.** A report whose `source_revision` disagrees with the analysed
  revision yields `UNKNOWN` records carrying the mismatch reason instead of a
  definitive score (roadmap: `docs/Development_Roadmap.md`).
- **Legacy revision keys (provider-API surface only).** `parseMutationReport` resolves
  the report revision via a `pick` chain that also reads the legacy option keys
  `source_revision`, `sourceRevision` and `revision` (`parseMutationReport` pick chain in `src/providers/mutation.ts`).
  A library caller who omits `mutationSourceRevision` but supplies one of these keys
  gets it used as the report revision; if it happens to equal `analyzedRevision` the
  freshness check treats the report as revision-matched (KNOWN score, decided verdict),
  weakening the missing-vs-mismatch distinction **on that API path only**
  (keys kept as documented surface with this caveat).
  Not reachable via the CLI: `src/cli.ts` forwards only `analyzedRevision`,
  `coverageMap`, and the explicit `--mutation-source-revision` flag.
- **Score is emitted only when honest.** The score follows Stryker's metric:
  `detected = Killed + Timeout`, `valid = detected + Survived + NoCoverage`,
  `score = detected / valid`. `CompileError`, `RuntimeError`, `Ignored` and `Pending`
  are excluded. A file with zero valid mutants (or an unrecognized mutant status)
  yields `UNKNOWN`, never a fabricated score.
- **Schema tolerance.** `schemaVersion` must be one of the explicitly tested forms
  `1`, `1.0`, `1.0.0`, `2`, `2.0`, `2.0.0`; untested minor versions (e.g. `2.1`) are
  unsupported and fail closed to `UNKNOWN`. The core `files[].mutants[]` shape is
  identical across v1 and v2. File entries missing a `mutants` array fail closed to
  `UNKNOWN` (`malformed mutation report: file entry missing or invalid mutants array`).

Setup: run Stryker with a JSON reporter, then invoke
`checktest --test <file> --mutation-report <mutation.json>`.

**Source:** `src/providers/mutation.ts`, `src/cli.ts` (`--mutation-report`),
`tests/providers/mutation.test.ts`.

---

## 20. Pending/skipped declarations and no-tests behavior

- There is **no** `PENDING` or `SKIPPED` status enum. `it.todo` and `it.skip` are reported as declaration gaps via the `declaration_gap` string (`declarationGapReason` in `src/adapters/typescript/support.ts`, attached in `src/adapters/typescript/collector.ts`). Both carry `availability: UNKNOWN` and never produce a FAIL verdict; coverage differs by gap class — `it.todo` (declaration-only) is `UNAVAILABLE`, while capability-gap forms such as `it.skip` (unsupported-form) are `PARTIAL`.
- **No-tests behavior** (a file with zero recognized declarations, e.g. `case-18-no-tests`): `analysisStatus` stays `SUCCESS` (the analysis itself completed), `evaluationStatus` is `FAILED`, `ruleResults`/`testResults` stay empty, CLI exits `2`. Source: `src/cli.ts` (`computeExitCode`), contract pinned in `tests/cli.test.ts`. Exit `2` is the single "no verdict" bucket; exit `0` means at least one scope was decided as `EVALUATED` (for a `file_level_only` rule the subject-level evaluation counts — see `computeExitCode`); exit `1` stays reserved for usage errors/crashes.
- **Exported test functions with no `it`/`test` call site** (`case-36-vitest-exported-test-fn`): a file whose only test-like code is an exported function body (not wrapped in `it`/`test`) has zero recognized declarations. The collector reports `assertion_count: 0` with `availability: KNOWN` and `coverage_status: COMPLETE` (no declarations to be incomplete about). CT-INT-001's `minimum_evidence_completeness: COMPLETE` admits the result, and the numeric threshold `assertion_count > 0` yields **FAIL**. This is the same outcome as any file with zero assertions in supported declarations — not a vitest-specific gap.
- **`expect(...).not.*` negation** (`case-37-vitest-not-to-throw`): a literal `.not` whose receiver is a direct `expect(...)` call maps through `ASSERTION_NEGATED_FORM_BY_MATCHER` to one of 15 negated form IDs (17 matcher keys — the original 6, plus 6 added with the matcher expansion, plus 4 called-with keys added 2026-12-28, where `not.toBeCalledWith` shares its form ID with `not.toHaveBeenCalledWith`), so `expect(() => {}).not.toThrow` counts as an established assertion → `COMPLETE` → **PASS**. Sync negated called-with is now supported: `expect(fn).not.toHaveBeenCalledWith(...)`, `expect(fn).not.toHaveBeenNthCalledWith(2, ...)`, and `expect(fn).not.toHaveBeenLastCalledWith(...)`. Only a NON-LITERAL computed `.not` (`expect(x).not[computedMatcher]`) or async negation (`expect(p).rejects.not.<matcher>` / `resolves.not.`) stays `UNKNOWN` → **INDETERMINATE**; a string-literal-resolvable `.not[m]` maps through `ASSERTION_NEGATED_FORM_BY_MATCHER` (§5). Async `.rejects.not.` / `.resolves.not.` negated forms remain deferred to milestone-2.
- **Vitest matchers** (`case-38-vitest-matchers`): `toHaveLength`, `toBeCloseTo` and `toBeGreaterThan` are all in `SUPPORTED_ASSERTION_FORMS` today; the golden pins `assertion_count: 3` with `coverage_status: COMPLETE` → **PASS**. Matchers outside the allowlist (e.g. a custom matcher not in `SUPPORTED_ASSERTION_FORMS`) still produce an unsupported-form record → `PARTIAL` → `UNKNOWN` → **INDETERMINATE**, same treatment as computed matchers (§5) or unmapped chai/should chains (§7). (`toBeCalledWith`/`toBeCalled` are aliases of the supported `toHaveBeenCalledWith`/`toHaveBeenCalled` forms and ARE recognized, including their sync negated forms.)

**Source:** `case-36-vitest-exported-test-fn`, `case-37-vitest-not-to-throw`, `case-38-vitest-matchers`; `src/adapters/typescript/capabilities.ts` (`SUPPORTED_ASSERTION_FORMS`); `src/adapters/typescript/support.ts` (`ASSERTION_NEGATED_FORM_BY_MATCHER`); `src/adapters/typescript/collector.ts` (unsupported matcher path).

---

## 21. Configuration layer (--config) — explicit-path-only, evidence semantics immutable

- **Schema**: `checktest.config.json` accepts four top-level keys — `rules` (an object keyed by rule ID), `sourceRevision` (the coverage-report revision declaration, §14.1), `frameworkOverride` (declared framework string; the explicit `--framework` flag beats it), and `policy` (optional policy contract v1 section, `docs/policy-contract.md` §5). Each rule entry permits five override keys — `enabled` (boolean), `thresholds` (object with optional `passAtLeast` / `failAtMost`, finite numbers, must satisfy `passAtLeast > failAtMost`), `severity` (`'error' | 'warning' | 'info'`), `execution_proof` (boolean; the ADR-048 per-rule kill-switch, default ON), and `mock_dependency_flag` (boolean; the ADR-050 mock-interception-unverified kill-switch, default ON). Unknown top-level keys or unknown per-rule keys are rejected at parse time as `UsageError`. Source: `src/core/config.ts` (`parseConfig`, `readRulesSection`, `parseAllRules` + `parseRuleOverride`, `parseSeverity`, `parseThresholds` + `assertThresholdOrder`). Immutability test: `tests/core/config.test.ts` — `applyConfigToRule` copies `evaluation` but never touches `unknown_evidence_policy` / `conflicting_evidence_policy` (`src/rules/registry.ts` `POLICY_FIELDS`), so evidence semantics cannot be reconfigured.
- **Explicit-path-only**: no implicit discovery — config file is read only when `--config <path>` is given on the CLI (`src/cli.ts`). The flag stores the path into `options.configPath` and the parsed file into `options.config`; `loadConfig(path, knownRuleIds)` throws `UsageError` on missing/unreadable file (`src/core/config.ts`). No other resolution strategy (cwd, home, etc.) exists.
- **Per-rule overrides limited to enabled / thresholds / severity / execution_proof / mock_dependency_flag ONLY**: `validateOverrideKeys` in `src/core/config.ts` rejects any key outside `RULE_OVERRIDE_KEYS = ['enabled', 'thresholds', 'severity', 'execution_proof', 'mock_dependency_flag']`. Evidence fields (`unknown_evidence_policy`, `conflicting_evidence_policy`) are structurally inaccessible via config. Thresholds cannot manufacture evidence — they adjust numeric cut-points only; INDETERMINATE on incomplete evidence remains fail-closed. Source: the constraint enforced by `applyConfigToRule` structural copy (`src/core/config.ts`).
- **Evidence semantics NEVER configurable**: the constraints (do not let configuration override evidence semantics; do not make severity automatically determine exit status without an explicit policy) are hard-coded in the apply path — `applyConfigToRule` returns `{ ...rule, evaluation: { ...rule.evaluation, pass_at_least, fail_at_most }, severity, ...executionProofOverride(overrides) }` and never touches `evaluation.unknown_evidence_policy` / `evaluation.conflicting_evidence_policy` (`src/rules/registry.ts` `POLICY_FIELDS`). Per-declaration INDETERMINATE on PARTIAL coverage, missing ≠ zero, and unsupported-form handling are unchanged by config.
- **Exit codes unchanged**: no `--ci` flag introduced; severity values do NOT drive exit codes (exit 0 = evaluated, 1 = usage error/crash, 2 = no-verdict bucket remain as-is). This was explicitly scoped out.
- **Thresholds rejected on local-decision rules**: config now REJECTS `thresholds` on local-decision rules (CT-INT-003, CT-MUT-001, CT-INT-004, CT-FRESH-001) at parse time (`src/core/config.ts`): `invalid --config: 'thresholds' is not configurable for local-decision rule '${ruleId}'`. CT-COV-001 has no local-decision hook (its thresholds are inert) and is refused by a separate guard: `invalid --config: thresholds are not configurable for rule '${ruleId}': its thresholds are inert`. Local-decision hooks bypass generic threshold evaluation, so user-supplied thresholds are refused rather than accepted inertly. **Historical note (superseded):** before this rejection, thresholds could land structurally but were inert at runtime for the then-covered local-decision rules; the contract comments in `ct-mut-001.ts` and `ct-cov-001.ts` record that earlier posture.
- **Validation-before-analysis**: `loadConfig` runs before `collectAnalysis` (`src/cli.ts` — `main` parses flags, loads config if present via `loadConfig`, THEN dispatches `runAnalysis`). Usage errors abort before any analysis work starts, keeping the failure mode deterministic and documented as exit 1.
- **Corpus behavior unchanged**: full corpus re-run against 14 repos produced identical aggregates to the baseline — SUCCESS 10 / UNSUPPORTED 3 / FAILED 1. No delta; config layer is orthogonal to framework detection and declaration collection. (Corpus ledger row: external artifact — not in repo.)

**Source:** `src/core/config.ts` (full module), `src/cli.ts` (--config wiring + main load-gate), `src/rules/registry.ts` (`POLICY_FIELDS` — immutability anchor), `src/rules/ct-mut-001.ts` (`local_decision`), `src/rules/ct-cov-001.ts` (activation semantics + `thresholds_inert`).

---

## 22. Mocha-class bare-global derivation

- **Derivation rule**: A file with bare `describe`/`it`/`test` declarations — no framework import and no local binding of those identifiers — is treated as a **mocha-class DERIVED signal** only when it has NO bare `expect(...)` call; a bare declaration plus a bare `expect(` takes the jest derivation (next bullet). This is not a runtime observation; mocha, chai, jasmine, ava, and jest all expose these globals, so the shape alone cannot distinguish among them. The same honesty frame applies as §18's global-vi note (vitest globals-only heuristic — inferred, not observed).
- **Jest keeps its own derivation**: Files with a bare declaration **plus** a bare `expect(...)` call keep the existing jest derivation (`framework_detection: PARTIAL`; the record's own provenance stays `DIRECT`, §4) because the 42 Jest/Vitest-specific matcher forms (of 46 total `SUPPORTED_ASSERTION_FORMS` entries — the other 4 are the `supertest-expect-*` forms and the `chai-to-equal` / `should-to-equal` forms) are Jest/Vitest matchers. Without `expect(`, only the mocha-class derivation fires.
- **Imported bindings block both derivations**: An explicit import such as `import { describe } from 'mocha'` or `import { expect } from 'vitest'` makes the identifier local, not global — neither derivation applies, and the file falls through to the standard framework-import detection path.
- **Supertest chains now classified**: mocha-derived files whose assertions are supertest fluent chains (`.expect(status)` / `.expect(status, body, …)`) are now classified as `supertest-expect-status` / `supertest-expect-body` and counted toward `assertion_count` (fixture `case-40-supertest-chains`: 2 assertions, `COMPLETE`/`KNOWN`/`PASS`; corpus: `express/test/res.sendStatus.js` (clone of expressjs/express — external artifact — not in repo). The earlier 'report zero' under-count no longer applies to these forms.
- **Remaining unclassified fluent-chain APIs**: node `assert.*` and unmapped chai/should chains (e.g. `expect(x).to.be.true`, `expect(x).to.have.nested.property(y)`) remain explicit-unsupported — the `assert` namespace is in `UNSUPPORTED_ASSERTION_NAMESPACES`. Unmapped expect-rooted chains and namespace-member chains land in the unsupported reporting path (`src/adapters/typescript/collector.ts` — expect-rooted unsupported matcher + namespace check) → `PARTIAL` → `UNKNOWN` → `INDETERMINATE`: never a silent drop and never a fabricated zero. The mapped chai `expect(x).to.equal(y)` / `to.eql(y)` and should.js `.should.equal(...)` / `.should.eql(...)` forms are classified as `chai-to-equal` / `should-to-equal`. See [Supported Syntax — Supertest HTTP Assertion Chains](./supported-syntax.md#supertest-http-assertion-chains).
- **Cross-reference**: Full behaviour table and source pointers are in [Supported Syntax — Framework Detection](./supported-syntax.md#framework-detection).

**Source:** `src/adapters/typescript/support.ts` (`detectFrameworkDetail`, `detectFramework`, `SUPERTEST_HTTP_METHODS`, `isSupertestChain`, `classifyForm` supertest branch), `src/adapters/typescript/collector.ts` (`FRAMEWORK_DERIVED_REASON`, unsupported reporting path), `case-28-global-vi` (fixture 28, parity note), `case-29-bare-global-jest` (fixture 29, jest-keeps-derivation), `case-30-bare-global-without-expect` (fixture 30, mocha-class derivation trigger), `case-40-supertest-chains`, `express/test/res.sendStatus.js` (corpus evidence — external artifact — not in repo: supertest `.expect(…)` chains now classified).

---

## 23. Python/pytest adapter — native tree-sitter primary, earned stdlib-ast fallback; mutation_score always UNKNOWN

- **Substrate: native tree-sitter primary, earned python3 stdlib-ast fallback.** Native tree-sitter (`tree-sitter` + `tree-sitter-python`, optionalDependencies) is the primary substrate, loaded lazily inside a guarded `require` (`src/adapters/python/collector.ts`). When the native modules are absent or fail to load, the collector spawns `python3 -c <AST_SCRIPT> <file>` and parses the module with the stdlib `ast` module — the earned fallback (`parseWithPythonAst`, `src/adapters/python/collector.ts`). `restorePristineRootNode` (`src/adapters/python/collector.ts`) repairs the upstream node-tree-sitter #181 undefined-rootNode race before any root read. `collectAnalysis` (`src/adapters/python/collector.ts`) tries native first, falls back to python3-ast on walk failure, and only then gives up. Absent both — native null AND `python3` fails — `unsupportedParser` emits `AnalysisStatus.UNSUPPORTED` (`src/adapters/python/collector.ts`), and the CLI turns that unsupported dispatch pair into exit 2 (`src/cli.ts`).

- **Unsupported assertion/declaration forms.** Gap strings VERBATIM from `src/adapters/python/support.ts`: `UNSUPPORTED_FORM_GAP = 'unsupported-form'`, `UNPARSEABLE_REPORT_GAP = 'unparseable-coverage-report'`, `NO_MUTATION_REPORT = 'no mutation report supplied'`. The `unsupported-form` constant is not @given-exclusive: `gapReason('unsupported-form')` is also the constant behind the `@given` property-based reason. Hypothesis `@given`-decorated tests are no longer a gap: their body assertions are counted with `availability: KNOWN`, `coverage` `PARTIAL` and reason `unsupported-form: hypothesis @given property-based count (not case-exhaustive)` (verbatim, `testEvidence` in `src/adapters/python/collector.ts`), plus a present-only `property_based: true` marker. The count is NOT case-exhaustive.

- **`property_based` signals a non-case-exhaustive count; consume the verdict, not `availability`.** `property_based: true` is detection-affirmative only — its absence is NEVER negative evidence about a test's nature. It is a JSON-only present-only key (`src/reporters/json.ts`, never `false`, `schemaVersion` stays `'0.6'`, SARIF unchanged). A real `@given` test has `value > 0` with `availability: KNOWN` and `coverage: PARTIAL` yet stays INDETERMINATE under CT-INT-001 — key on the verdict, never on `availability`.

- **mutation_score always UNKNOWN in v1.** No mutmut wiring. The file-level record and the per-declaration record (`src/adapters/python/collector.ts`) both emit `availability: Availability.UNKNOWN` with reason `gapReason('no-mutation-report')` = `'no mutation report supplied'` (`NO_MUTATION_REPORT`, `src/adapters/python/support.ts`). `PROVIDER_HINTS = ['coverage-py', 'pytest-cov', 'mutmut']` (`src/adapters/python/support.ts`) is declared; `doctor` reads it for display-only reads — no evidence wiring consumes it (`src/adapters/python/adapter.ts` labels `providerHints` "DECLARED BUT UNCONSUMED — ADR-033 §Decision 1"); `mutmut` is a hint, not a wired provider. ADR-033 exists (`docs/adr/ADR-033-per-language-adapter-modules-formal-contract.md`).

- **mutmut 3.x artifact shapes — no Stryker-style per-mutant JSON; not parsed today.** Verified against a real mutmut 3.10.0 run (2026-12-14, isolated sample outside the repo). mutmut 3.10.0 emits NO Stryker-shaped per-mutant JSON report and has no `junitxml` subcommand. Its native artifacts are: a global summary `mutants/mutmut-cicd-stats.json` with integer count keys (`killed`, `survived`, `total`, `no_tests`, `skipped`, `suspicious`, `timeout`, `check_was_interrupted_by_user`, `segfault`); per-source `mutants/<source>.meta` files carrying `exit_code_by_key` (only integer exit codes `0` and `1` observed — `0` survived/not-killed, `1` killed; other statuses not observed), `source_span_by_key`, `durations_by_key` and related maps, with no human status string field; and text-only statuses via `mutmut results` (`<mutant_name>: <status>`; `killed` and `survived` observed). CheckTest does not parse any mutmut artifact today — wiring a mutmut provider is deferred to a later wave. `parseMutationReport` (`src/providers/mutation.ts`) reads Stryker reports only, so `mutation_score` remains `UNKNOWN` (reason `NO_MUTATION_REPORT` = `'no mutation report supplied'`, `src/adapters/python/support.ts`) for mutmut users; `PROVIDER_HINTS` (`src/adapters/python/support.ts`) lists `mutmut` as a declared hint, not a wired provider.

- **Coverage input formats: coverage.py JSON + lcov ONLY.** `parseCoverageReport` (`src/adapters/python/collector.ts`) detects lcov via `text.includes('SF:')` / `.lcov` suffix and coverage.py JSON via `files[].executed_lines`. The analyzed test file must appear in the report — basename match. A missing entry throws `no entry for <label> in lcov report` or `no entry for <label> in coverage.py report` (verbatim; `label` is the resolved report key, falling back to the analyzed file), caught → an `unparseable-coverage-report` UNKNOWN record (`src/adapters/python/collector.ts`).

- **Dispatch.** `resolveAdapter` layers explicit flag > manifest signature > extension (`src/adapters/registry.ts`); `decidedBy` is `'flag' | 'manifest' | 'extension' | 'unsupported'` (`src/adapters/registry.ts`). An unsupported pair (`adapterId === null || decidedBy === 'unsupported'`) throws `UnsupportedDispatchError` → exit 2 (`src/cli.ts`). Pinned per-repo: `tests/integration/python-slice-corpus.test.ts` asserts `decidedBy ∈ {flag, manifest, extension}`.

- **Corpus-validated limit (static collection).** The pytest repo's unittest-form tests report `assertion_count = 0`, so CT-INT-001 returns FAIL — the honest verdict of static collection, pinned deliberately: pass 30 / fail 40. Packaging pass 84 / fail 1 (85 total), click pass 42 / fail 0 (summary pins in `tests/integration/python-slice-corpus.test.ts`).

**Source:** `src/adapters/python/collector.ts` (`restorePristineRootNode`, `parseWithPythonAst`, `collectAnalysis`, `unsupportedParser`, `parseCoverageReport`, `testEvidence`); `src/adapters/python/support.ts` (`PROVIDER_HINTS`, `UNSUPPORTED_FORM_GAP`, `NO_MUTATION_REPORT`, `UNPARSEABLE_REPORT_GAP`); `src/adapters/python/capabilities.ts` (`SUPPORTED_FRAMEWORKS`); `src/adapters/python/adapter.ts` (`providerHints` label); `src/adapters/registry.ts` (`resolveAdapter`, `decidedBy`); `src/cli.ts` (unsupported dispatch → exit 2); `tests/integration/python-slice-corpus.test.ts` (summary pins + `decidedBy` assertion); `docs/adr/ADR-033-per-language-adapter-modules-formal-contract.md`.

---

## 24. Evidence Strength Contract

`EvidenceStrength` (`src/core/evidence.ts`) is the third independent axis on an `EvidenceRecord`, alongside `provenance` and `availability`: **how** an assertion was established, along the syntax → execution axis. It is orthogonal to both other dimensions — a form can be fully classified and still be only observed, never executed, and `Availability.UNKNOWN` stays `UNKNOWN`: nothing here promotes a value to a definite claim. `UNKNOWN` is never promoted (roadmap §277 — external artifact — not in repo).

### 24.1 Taxonomy

| Strength                | Definition                                                                                                                                                                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EXECUTION_ESTABLISHED` | A straight-line test-body assertion: executing the test proves the assertion itself ran. In Python, a unittest `TestClass` method IS a straight-line test body; class-method containment is not nesting.                                                                                                 |
| `SYNTAX_OBSERVED`       | The assertion form is visible in source, but execution does not establish it (nested helper called from the body; assertion in a conditional/loop branch). pytest `@given` properties are this level even though their assertions are now counted: `PARTIAL` coverage keeps executability unestablished. |
| `UNSUPPORTED`           | The adapter cannot classify this form at all.                                                                                                                                                                                                                                                            |

Classification is language-specific and lives in the adapters (`src/adapters/*`); core only names the axis.

### 24.2 Per-language mapping

**TypeScript (jest/vitest)** — `src/adapters/typescript/regex-assertion-count.ts` (`classifyFormStrength`), `src/adapters/typescript/collector.ts` (file-level + per-declaration strength assignment):

| Construct                                                                                                                             | Strength                |
| ------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Straight-line module-level assertion (all 6 straight-line rules hold)                                                                 | `EXECUTION_ESTABLISHED` |
| Assertion nested in a helper/branch/callback, or a gapped modifier declaration (`it.each` over a non-literal table/`skip`/`only`/...) | `SYNTAX_OBSERVED`       |
| Unclassifiable matcher, computed matcher, or gapped declaration with no classified form                                               | `UNSUPPORTED`           |

Aggregation: weakest-finding-wins at file level and per-declaration (`classifyFormStrength`: an unclassifiable form outranks a classified-but-unestablished one, which outranks a straight-line one). A scan that found nothing is `EXECUTION_ESTABLISHED` — its value 0 is definite.

**Python (pytest/unittest)** — `src/adapters/python/collector.ts` (`countAsserts` native + `AST_SCRIPT`):

| Construct                                                                                 | Strength                                                                                                                 |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| pytest/unittest straight-line body assertion (class-method containment is NOT nesting)    | `EXECUTION_ESTABLISHED`                                                                                                  |
| Assertion inside a helper called from the body, or inside `if`/`for`/`while`/`try` branch | `SYNTAX_OBSERVED`                                                                                                        |
| `@given`-decorated test (assertions counted, tagged `property_based: true`)               | `SYNTAX_OBSERVED`; `value > 0`, `availability: KNOWN`, `CollectionStatus.PARTIAL` retained                               |
| pytest `.raises` receiver (`self.assertRaises`)                                           | counted in `totalAsserts`, strength `EXECUTION_ESTABLISHED` on both substrates (class-method containment is not nesting) |
| Non-pytest `.raises` receiver form (e.g. `foo.raises(Exception)`)                         | counted in `totalAsserts`, strength `UNSUPPORTED` on both substrates                                                     |

Aggregation: weakest-strength at subject level (`aggregateSubjectStrength`); per-declaration uses the same weakest reduction over its asserts (see `testEvidence`).

### 24.3 Orthogonality

`evidenceStrength` is independent of `availability` and of `collection status`. A strength never turns `UNKNOWN` into `KNOWN`, and an observed form is never upgraded to execution-established by inference. `Availability.UNKNOWN` stays `UNKNOWN` regardless of strength.

### 24.4 Report exposure

`evidenceStrength` is serialized today in BOTH report formats, at three documented locations:

1. **JSON evidence records.** `serializeEvidence` emits the record's strength via `setIfPresent(json, 'evidenceStrength', record.evidenceStrength)` (`serializeEvidence` in `src/reporters/json.ts`), on the file-level `evidence` map and on every `testResults[].evidence` record.
2. **JSON findings.** `serializeFinding` emits the finding's strength via `setIfPresent(json, 'evidenceStrength', finding.evidenceStrength)` (`serializeFinding` in `src/reporters/json.ts`), on `ruleResults[]` and `testResults[].ruleResults[]`. The finding's value is copied from the evidence record the verdict rests on, only when that record carries one (`src/core/evaluation.ts`); `RuleFinding` declares it optional (`src/core/result.ts`, `RuleFinding.evidenceStrength`).
3. **SARIF result properties.** `serializeResult` emits the finding's strength into `runs[0].results[].properties.evidenceStrength` (`serializeResult` in `src/reporters/sarif.ts`). The SARIF reporter does not serialize evidence records (§17), so result properties are the only SARIF location.

All three locations are present-when-present (`setIfPresent` in `src/reporters/json.ts`; the SARIF `undefined` guard): an omitted evidenceStrength means no strength value was supplied and MUST NOT be read as EXECUTION_ESTABLISHED. The field is never defaulted, never emitted as null or an empty string, and never invented for a verdict that rests on no strength-classified record.

Byte-exact goldens pin all three locations with BOTH `EXECUTION_ESTABLISHED` and `SYNTAX_OBSERVED`: `tests/reporters/fixtures/case-26.json` and `tests/reporters/fixtures/case-26.sarif.json`, generated from a real CLI run over `tests/fixtures/int003-probes/probe-mixed.test.ts` (one straight-line test → `EXECUTION_ESTABLISHED` PASS; one callback-nested test → `SYNTAX_OBSERVED` INDETERMINATE), fixture root normalized to `<fixture-root>`. The reporter golden tests in `tests/reporters/json.test.ts` and `tests/reporters/sarif.test.ts` consume them through `runAnalysis` (`src/cli.ts`), the CLI's own collect→evaluate→serialize pipeline.

**Source:** `src/core/evidence.ts` (`EvidenceStrength` enum), `src/core/evaluation.ts` (record → finding copy), `src/core/result.ts` (`RuleFinding.evidenceStrength`), `src/reporters/json.ts` (`setIfPresent`, `serializeEvidence`, `serializeFinding`), `src/reporters/sarif.ts` (`serializeResult`), `src/cli.ts` (`runAnalysis`); goldens: `tests/reporters/fixtures/case-26.json`, `tests/reporters/fixtures/case-26.sarif.json`.

## 25. Coverage Input Formats and File Identity Matching

The TypeScript external coverage provider accepts explicitly shaped JSON reports plus lcov text for the supported coverage inputs.

Raw Vitest `coverage-final.json` (shape A: flat Istanbul map `{ "<absPath>": { statementMap, s, ... } }`) is now parsed natively by `src/providers/coverage.ts`; covered lines are the sorted unique `statementMap[*].start.line` values whose hit count in `s` is > 0 (the derive recipe, ). Malformed shape-A entries fail closed: `UNKNOWN` / `UNAVAILABLE`, never a zero-coverage `KNOWN`. Other raw JSON shapes still require conversion (Istanbul `covered`, or the derived c8 `files.<path>.coveredLines`) before passing `--coverage-report`.

lcov text reports (`.lcov` suffix or `SF:`-bearing text) are parsed natively by `src/providers/coverage.ts` (`parseLcov`), mirroring the Python adapter's detection and `DA:` extraction (`parseCoverageReport` in `src/adapters/python/collector.ts`): records split on `end_of_record`, keyed by the record's `SF:` path, and covered lines are the `DA:<line>,<hits>` entries with hits > 0. Detection runs only after JSON parsing fails, so every JSON shape keeps precedence. Fail closed: a record with missing or malformed line data is `UNKNOWN` / `UNAVAILABLE` with an explicit reason (`malformed lcov DA: line`, `lcov record carries no DA: line data`), never a fabricated zero; a report with no `SF:` records fails closed at report level (`malformed lcov report: no SF: source file records found`). Revision freshness reuses the shared mismatch / unknown-revision reasons unchanged. Malformed required fields fail closed: array-valued `covered`/`files` and top-level array reports are rejected as `unsupported coverage report format`; an Istanbul lines array with a non-numeric, non-null element is `UNKNOWN` / `UNAVAILABLE` (`missing or invalid coverage lines array`); c8 `coveredLines`/`covered` with a non-numeric element is `UNKNOWN` / `UNAVAILABLE` (`missing or invalid coveredLines array`). Supported versions/shapes and the advisory-vs-verdict-affecting map: [external-report-ingestion.md](./external-report-ingestion.md).

| Format                                     | Provenance | Freshness check                                                                                                                                                                                                          | Example                                                       |
| ------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Istanbul JSON                              | `EXTERNAL` | source revision must be declared and equal the analyzed revision for a `KNOWN` freshness claim; mismatch or unknown revision → `UNKNOWN` / `UNAVAILABLE`                                                                 | `{ "covered": { "/abs/file.js": [null, 1, 0] } }`             |
| c8 JSON                                    | `EXTERNAL` | source revision must be declared and equal the analyzed revision for a `KNOWN` freshness claim; mismatch or unknown revision → `UNKNOWN` / `UNAVAILABLE`                                                                 | `{ "files": { "/abs/file.js": { "coveredLines": [1, 3] } } }` |
| Per-test-run derived shape                 | `EXTERNAL` | source revision plus explicit mapping plus `--per-test-run`; numeric per-declaration attribution only when `KNOWN` + `COMPLETE`                                                                                          | derived c8-shaped report plus mapping plus attestation        |
| Raw Vitest `coverage-final.json` (shape A) | `EXTERNAL` | source revision must be declared and equal the analyzed revision for a `KNOWN` freshness claim; mismatch or unknown revision → `UNKNOWN` / `UNAVAILABLE`; malformed entry → `UNKNOWN` / `UNAVAILABLE`                    | `{ "<absPath>": { "statementMap": {...}, "s": {...} } }`      |
| lcov text (`.lcov` / `SF:`)                | `EXTERNAL` | source revision must be declared and equal the analyzed revision for a `KNOWN` freshness claim; mismatch or unknown revision → `UNKNOWN` / `UNAVAILABLE`; malformed or line-data-free record → `UNKNOWN` / `UNAVAILABLE` | `SF:/abs/file.js` + `DA:1,1` … + `end_of_record`              |

**File identity matching.** Exact normalized path match is preferred. Explicit mapping uses `--coverage-map <from>=<to>`; a mapped-missing target yields reason `no coverage data for <mappedTo>`, optionally prefixed with the mapping reason. Without mapping, an exact miss with multiple basename collisions fails closed with reason `ambiguous basename match: <sorted colliding paths>`, availability `UNKNOWN`, coverage status `UNAVAILABLE`, no numeric value (undefined, or the c8 fail-closed empty array); never wrong-file selection.

Cross-reference: [§14](#14-external-coverage-provider) and ADR-031 for mapped semantics; do not duplicate.

**Source:** `src/providers/coverage.ts` (`isVitestShapeA`, `shapeACoveredLines` — shape-A native parse; `parseVitestShapeA`, `makeMalformedRecord` — fail-closed malformed; `parseLcov` — native lcov parse with fail-closed line-data handling; `makeIstanbulRecord`, `freshnessReason` — freshness; `parseIstanbul`, `parseC8` — other raw shapes; `unknownRecord` — ambiguous-basename fail-closed); `docs/adr/ADR-031-ct-cov-001-active-file-level-mapped-coverage.md`.

## 26. Test Identity Contract

- **Scope**: `TestIdentity` is unique within ONE analysis run (per-analysis), covering the recognized per-test slices emitted by that run.
- **Determinism**: identical input → identical ids; no clock, no randomness; source-order counter. See `src/core/analysis.ts` (`TestIdentity`), `src/adapters/typescript/collector.ts` and `src/adapters/python/collector.ts` (test-id construction + source-order index counter).
- **Format**: `<file>#<declaration>@<line>:<index>`.
  - TS: `sample.test.ts#it@2:0`, `sample.test.ts#it@2:1` (two `it` on one line); `it.each` token: `sample.test.ts#it.each@2:1`.
  - Python: `pytest_sample.py#test_add@4:0`; same-line index always 0 in valid Python because a `def` owns its logical line (collision structurally impossible; guard exists anyway).
- **Explicit non-promise (locked ruling D8)**: ids are NOT stable across edits — inserting a declaration earlier in a file shifts subsequent per-line indices and line numbers. Consumers must not persist ids across runs/edits as foreign keys.
- **Type check**: docs-only; no TS source changed, so `tsc` is not affected (acceptance: tsc clean).

**Source:** `src/core/analysis.ts` (`TestIdentity`); `src/adapters/typescript/collector.ts` + `src/adapters/python/collector.ts` (id construction, source-order index); tests: `tests/adapters/typescript/collector.test.ts`, `tests/adapters/python/collector.test.ts` (id-format assertions pin the contract).

Cross-reference: Coverage-input file identity is in §25; declaration/test identity is scoped here, not duplicated.

## 27. Rule Lifecycle

`RuleStatus` is a closed set of three operational states, declared as a const object with a derived union in `src/core/rule.ts` (`RuleStatus`; not a TS enum and not an inline union — the wire values stay `'active' | 'draft' | 'deprecated'`).

| Status       | Default run                               | Explicit `--rule <id>`                                        | Registration requirement            |
| ------------ | ----------------------------------------- | ------------------------------------------------------------- | ----------------------------------- |
| `active`     | evaluated; verdict reported               | same                                                          | none                                |
| `draft`      | excluded: no verdict, no evidence wiring  | opt-in: evaluated like an `active` rule, real verdict emitted | none                                |
| `deprecated` | evaluated; verdict reported until removal | same                                                          | non-empty `deprecatedSince` version |

- **Draft gate.** `decide` in `src/core/evaluation.ts` short-circuits a draft rule before any evidence guard unless its id is in `explicitRuleIds` (the CLI's `--rule`). Naming the rule IS the opt-in — the verdict that follows is genuine, not a synthetic INDETERMINATE. Contract prose: `src/core/rule.ts` (RuleStatus contract comments).
- **Deprecated rules** have no engine special case (`src/core/rule.ts`): they run by default and report a verdict. `deprecatedSince` is enforced at registration by `validateRule` → `guardEvaluationLifecycle` (`src/rules/registry.ts`); a deprecated rule without it is rejected with `deprecatedSince must be a non-empty string when status is deprecated`.
- **Registration is explicit** and re-registering an id replaces the entry (`registerRule` in `src/rules/registry.ts`). Validation covers id shape, classification, thresholds, severity, status and advisory fields (`validateRule`); evidence policy fields are immutable via config (§21).
- **Report exposure differs by format.** JSON carries `ruleStatus` on each finding (`serializeFinding` in `src/reporters/json.ts`); SARIF carries `status` (and `deprecatedSince` when present) on the rule descriptor (`src/reporters/sarif.ts`). See the §17 asymmetry note.
- **Historical posture.** ADR-030 (`docs/adr/030-draft-rules-produce-no-verdicts.md`) recorded the earlier "draft rules produce no verdicts" decision and was amended by ADR-031 for CT-COV-001. Its blanket statement about future draft rules is superseded for opt-in runs by the enforcement above; the ADR is retained as history, not rewritten here.
- **Today's registry** contains ten registered rules, all `active`: CT-INT-001, CT-INT-003, CT-INT-004, CT-INT-005, CT-COV-001, CT-MUT-001, CT-FRESH-001, CT-INT-006, CT-DET-001, CT-EXC-001 (`src/cli.ts` `main` — ten `registerRule` calls; rule files `src/rules/ct-{int-001,int-003,int-004,int-005,cov-001,mut-001,fresh-001,int-006,det-001,exc-001}.ts` each declare `RuleStatus.ACTIVE`). `src/rules/ct-demo-001.ts` declares `RuleStatus.ACTIVE` (`src/rules/ct-demo-001.ts`) but is an unregistered N/A-path stub, referenced only in tests as an unregistered N/A witness (`tests/integration/fixtures.test.ts`); it is not a shipped rule. `src/rules/ct-dup-001.ts` declares `RuleStatus.DRAFT` and is an unregistered DRAFT prototype (NOT a production capability). No draft or deprecated rule is registered, so the gates above are contract behavior for future rules, not currently exercised by a shipped rule.

**Source:** `src/core/rule.ts` (`RuleStatus`); `src/core/evaluation.ts` (`decide` draft gate); `src/rules/registry.ts` (`validateRule`, `guardEvaluationLifecycle`, `registerRule`); `src/reporters/json.ts` (`serializeFinding` `ruleStatus`); `src/reporters/sarif.ts` (rule descriptor status); README.md (Rule lifecycle section); `docs/adr/030-draft-rules-produce-no-verdicts.md`.

## 28. Adapter dispatch across working directories

Adapter selection is stable across working directories for every file extension a shipped adapter claims. The manifest layer is filtered by extension affinity: a manifest candidate must both match a manifest signature AND claim the file's extension (`resolveAdapter` manifest layer in `src/adapters/registry.ts`), so a `package.json` in the current working directory cannot route a `.py` file to the TypeScript adapter (ADR-034 Amendment). From a manifest-owning directory (repo root): `.py` → `python-pytest-adapter` with `decidedBy: 'extension'`; `.rs` → `UNSUPPORTED` / `NO_ADAPTER_MATCHED`; `.ts` → `typescript-jest-adapter` with `decidedBy: 'manifest'` (unchanged).

- **`decidedBy` is provenance, not stability.** The resolved adapter id is cwd-stable for claimed extensions, but `decidedBy` records which layer decided and may still differ by working directory: with a matching manifest present the layer is `'manifest'`, without one it is `'extension'`. The dispatch tuple `(filePath, flags, filesystem state)` remains deterministic (ADR-034 §Decision item 3).
- **Manifest matching is file existence, not manifest parsing.** The manifest layer tests manifest-FILE EXISTENCE via `fsState.manifestExists` (`src/adapters/registry.ts`; callers: `doctor` and `runAnalysis` in `src/cli.ts`); it does not parse a `frameworks` array. The extension-affinity filter is the whole refinement — the uniqueness check (`src/adapters/registry.ts`) and the layer order `flag > manifest > extension` are unchanged.
- **Pre-fix workaround (historical, pre-ADR-034 fix).** On checkouts before the fix, the workaround was to force the intended adapter with `--adapter <id>` (e.g. `check --test path/to/test.py --adapter python-pytest-adapter`) or to run from a directory without a conflicting manifest; both yielded the adapter the fixed dispatch now selects by itself. No workaround is needed today.

**Source:** `src/adapters/registry.ts` (`resolveAdapter` — manifest layer, extension layer, unsupported); `src/adapters/adapter.ts` (`extensions` also gate manifest candidacy); `src/cli.ts` (`runDoctorDispatch`, `runAnalysis`); `docs/adr/ADR-034-layered-adapter-dispatch-recorded-decision.md` §Amendment. Probes from repo root: `check --test tests/adapters/python/fixtures/pytest_sample.py --type UNIT` → exit 0, `python-pytest-adapter`, `decidedBy: extension`; `doctor --test ... --json` → `adapterId: python-pytest-adapter`, `decidedBy: extension`; repo-root `.rs` → exit 2 / `NO_ADAPTER_MATCHED`, pinned by `tests/cli.test.ts`.

---

## 29. Post-v1.15.1 backlog initiative

The initiative closed the seven backlog register items. `REPORT_SCHEMA_VERSION` stayed `0.6`; ADR-042 held (no envelope key add/remove/rename).

**(a) python-slice-corpus — RESTORED, machine-local.** Verdict `FEASIBLE`: all four feasibility conjuncts PASS, the recipe re-ran (exit 0), all six raw-artifact sha256 values re-verified, and the corpus suite executes green — `npx jest tests/integration/python-slice-corpus.test.ts`: 21 passed, 21 total, 0 skipped. Disclosed behavior: the corpus directory is gitignored, so every checkout without the corpus lacks the manifest and the `it.skip` manifest guard in `tests/integration/python-slice-corpus.test.ts` remains the honest default — the suite runs when the manifest is present, skips when absent. Evidence: `VERDICT: FEASIBLE` with the per-conjunct (a)-(d) table, the recipe run, jest output, and the skip-guard KEPT decision.

**(b) CI Option C: measured-dispatch landed, UNPROVEN-on-runner.** `.github/workflows/stryker-dispatch.yml` (89 lines) landed: `workflow_dispatch`-ONLY (no `schedule`, no `cron`, no `pull_request`/`push`), one scoped-recipe stryker run per dispatch (config PATH positional, no `--configFile`, Stryker stays out of CI by declared policy; the amendment is a gated policy edit deferred to a later owner decision). The workflow file's `on:` block carries `workflow_dispatch` only.

**(c) 22 expectation-gap clusters: resolved expectation-side. All 22 clusters answered exactly once, every batch "Amend expectations" plus cleanup (publish the canonical `unsupported-form` constant; remove the ordinary per-test `line_coverage` copy). Zero src/ bugs designated, zero deferrals. 218 conformance tests green (current suite count; re-verified: `npx jest tests/conformance` → 218 passed).

Adoption landed: the conformance harness now reads the `*ByLanguage` sidecar branches via the exported deep-merge helper `mergeExpected` in `tests/conformance/harness.ts`; each branch is authoritative per key over the shared block (branch key wins per leaf, arrays/scalars/null replace, branch absent → shared identity), and shared blocks remain for branchless fixtures. The two EXPECTED-REMAINING shared-only residuals (CF-COND-001 python `unestablished_assertions`, CF-UNSUP-001 python `unclassified_constructs`) are reported residuals in the observation table, not failures. C-2's `perTest line_coverage` MUST_BE_ABSENT rule stands — src now complies.

**(d) §4.7 closed: no human summary ever.** `check` never emits a separate human count summary. Rejected alternatives, one reason each: a stderr-only summary (a second output surface with no demonstrated need); an opt-in stdout summary flag (two documented stdout shapes when the envelope already carries the counters); an always-on stdout summary (changes the default report bytes); a new envelope key (ADR-042 freezes the envelope). `[docs/reporting-contract.md §4.7](reporting-contract.md)` records the closure + rationale; default `check` stdout is pinned byte-for-byte by `tests/cli.test.ts` (`PINNED_STDOUT_SHA256` block; digest `53cae9ec...`).

**(e) Observation statuses — both awaiting first real data.**

- Item 7 (checkchange Option A WARN/FAILED path on a real runner): `PENDING-PR`. Public run `44939792339` (GitHub run — external artifact — not in repo) was a push (base `8c345ea`, gate `NOT_EVALUATED`, exit 0); the WARN/FAILED path is unproven on a real runner until a PR lands. Not a task in this initiative.
- Stryker measured-dispatch experiment: CLOSED. The first dispatch datum landed (run 44968057090 — GitHub run, external artifact — not in repo) and the declared status is manual-only.

**Source:** internal backlog initiative record.

---

## 30. Node `assert` Is a Detected-but-Unsupported Assertion Namespace

`node:assert` calls (`assert.strictEqual(...)`, `assert.equal(...)`, ...) are **detected but never counted**. The namespace guard in `src/adapters/typescript/collector.ts` resolves the call's root identifier and, when it is one of `UNSUPPORTED_ASSERTION_NAMESPACES = ['assert', 'chai', 'should']` (`src/adapters/typescript/support.ts`), records an unsupported-form construct with reason `'assert' is not a supported assertion form` — `form: null`, `established: false`. The construct therefore never enters `assertion_count`; the file is `PARTIAL` and CT-INT-001 yields **INDETERMINATE**, never PASS and never FAIL.

- **Bare `assert(x)` is captured by the custom-helper path, not silently dropped.** `classifyForm` requires a property-access callee (`classifyForm` in `src/adapters/typescript/support.ts`); a bare call has no matcher to read, so it returns `null` — but the bare name matches `CUSTOM_HELPER_NAME_PATTERNS` (`/assert/i`), so `looksLikeCustomHelper` captures `assert(x)` as an unsupported-form custom-helper record: the capture is visible in report output, not a silent drop (the §7 heuristic gap applies to unknown namespaces, not to the `assert` name itself). Only `assert.<member>(...)` forms reach the namespace guard.
- **Census size: 42 rows.** The external B census (external artifact — not in repo) carries 42 node-assert-unsupported rows after the gap-closure re-run (37 before -> 42 after). The regrowth is the documented fence-maintenance cost of the hand-maintained `UNSUPPORTED_ASSERTION_NAMESPACES` list.
- **Frozen semantics (Q10 = B).** The reason stays `'assert' is not a supported assertion form`; the boundary is stated here and in [Supported Syntax — Not Recognized](./supported-syntax.md#not-recognized-recorded-as-unsupported-forms) (`docs/supported-syntax.md`, Not Recognized section). No src/ change.
- **Deferral clause.** Supporting node:assert becomes a dedicated milestone unit **only if** a future census shows demand, and only with per-form static semantics (strict vs loose equality, `assert.ok`, `assert.ifError`, `assert.doesNotReject`, ...) plus characterization fixtures (true + near-miss) first. Partial-namespace support (bare `assert(x)` plus loose `assert.equal`) was rejected: it would create a mixed PASS/INDETERMINATE split inside one namespace.

**Source:** `src/adapters/typescript/collector.ts` (namespace guard + reason), `src/adapters/typescript/support.ts` (`UNSUPPORTED_ASSERTION_NAMESPACES`, `classifyForm` property-access guard, `CUSTOM_HELPER_NAME_PATTERNS`/`looksLikeCustomHelper`), `docs/supported-syntax.md` (Not Recognized section), external census 37→42 (external artifact — not in repo), frozen decision (Q10 = B).

---

## 31. Framework-Unknown Files Are UNSUPPORTED-as-Expected

A file whose detected framework is `unknown` — no detectable `jest`/`vitest`/`mocha`/`bun` runtime signal — is reported at **report level** as `analysisStatus: UNSUPPORTED`, `completeness: NOT_APPLICABLE`, with the verbatim reason:

```
framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]
```

The reason is built by `unsupported` in `src/adapters/typescript/collector.ts` from `SUPPORTED_FRAMEWORKS` in `src/adapters/typescript/capabilities.ts` (now `['jest', 'vitest', 'mocha', 'bun']`). No `testResults` are emitted, so the file contributes neither PASS nor INDETERMINATE to test-level numerics.

- **Reversal of the framework boundary (2026-12-06).** The frozen boundary ("no adapter and no widening planned; this is the declared boundary, not a gap to close", `SUPPORTED_FRAMEWORKS` fixed at `['jest', 'vitest', 'mocha']`) was reversed: `bun:test` imports are detected by the `bun:test` branch added to `detectFrameworkDetail` in `src/adapters/typescript/support.ts`, `bun` is added to `SUPPORTED_FRAMEWORKS` in `src/adapters/typescript/capabilities.ts`, and files importing from `bun:test` report framework `bun` instead of `unknown`/UNSUPPORTED. Historical record preserved: the frozen boundary stands as it was; this section records what changed and when.

- **Corpus size: 7 files** (external artifact — not in repo). Five `vitest` UI specs (`test/ui/test/{trace,watch-updates,editor,ui,trace-stream}.spec.ts`) import `@playwright/test`; `react packages/dom-event-testing-library/testHelpers.js` and `react-testing-library tests/failOnUnexpectedConsoleCalls.js` carry no runner import at all .
- **Declared product boundary.** The framework list `['jest', 'vitest', 'mocha', 'bun']` is the product boundary; no Playwright adapter is planned at milestone-1. Bun support extends the existing typescript-jest-adapter seam — the `bun:test` branch in `detectFrameworkDetail` (`src/adapters/typescript/support.ts`) — with no separate adapter and no schema change. See §4 for the detection rules that leave these files `unknown`.
- **The two helper-only files assert nothing by design.** `testHelpers.js` and `failOnUnexpectedConsoleCalls.js` are setup/helper modules, not test modules; the UNSUPPORTED verdict is the honest outcome, not a missed detection. Folding them into a bucket would overstate coverage.

**Source:** `unsupported` in `src/adapters/typescript/collector.ts` (reason build), `SUPPORTED_FRAMEWORKS` in `src/adapters/typescript/capabilities.ts`, `detectFrameworkDetail` in `src/adapters/typescript/support.ts` (`bun:test` branch), §4 (framework detection), 7-file corpus census (external artifact — not in repo).

---

## 32. Zero-Assertion FAILs and Their Known False-Negative Causes

**Fresh baseline (fresh — re-measured 2026-12-14 with current build; not merged with the historical census).** Re-running the current analyzer (current build, `npm run build` / `tsc`) over the 14 tracked-corpus manifest entries (the tracked corpus manifest; clones present on disk; one manifest-declared test file per entry, command shape `node dist/src/cli.js --test <clone_dir>/<test_path> --type <TYPE>`) yields **5** zero-assertion FAIL rows (`CT-INT-001: assertion_count=0 <= 0`), all in two repos: `jest` 1, `axios` 4 (all other manifest entries 0). Per-row causes (this run): (1) `jest` `deepCyclicCopyReplaceable.test.ts` `test@178:0` "json from Response" — **true zero-assertion** (exercise-only body calls `deepCyclicCopyReplaceable` twice; no `expect`/assert; the FAIL is correct, not a recognition miss). (2) `axios` `tests/unit/axios.test.js` `it@42:0,46:0,50:0,59:0` (four tests, same helper) — **helper-encapsulated assertion + unsupported node-assert namespace**: each test body delegates to a local helper whose name does not match the custom-helper name pattern (`CUSTOM_HELPER_NAME_PATTERNS` in `src/adapters/typescript/support.ts`) and whose body uses `assert.strictEqual` (`node:assert`, an unsupported namespace per §30 / `UNSUPPORTED_ASSERTION_NAMESPACES` in `src/adapters/typescript/support.ts`; out-of-scope helper resolution per §34). The collector records no in-body assertion, so the result is a COMPLETE zero-assertion FAIL (misleading-as-zero: a real assertion exists but is out-of-scope + unsupported-namespace). This bucket is distinct from cause 1/cause 2 below and adjacent to §30/§34. Artifacts (reproducible, public-safe): the fresh-baseline artifacts (Markdown + JSON).

**Historical census (history — external artifact, not re-measured).** All **86** external-census FAILs carry the identical reason `CT-INT-001: assertion_count=0 <= 0`. Per-repo split (re-aggregated from the 99 retained B-reports — external artifacts — not in repo — no re-clone): express 26, apollo-server 22, testcontainers-node 15, react 14, redux 7, vitest 2 ( §2). The count measures **recognized** forms within the declared form vocabulary (`SUPPORTED_ASSERTION_FORMS`); it is a real measurement, not a fabricated zero. This 86-FAIL figure is cited as history only; it is not merged with the fresh 5-row baseline above.

- **Known false-negative cause 1 — supertest chains read as declaration gaps — CLOSED for the in-file shape (`isSupertestChain` landed at `src/adapters/typescript/support.ts:506`).** A supertest fluent chain (`request(app).post('/').expect(413, done)`) is not a recognized assertion; the collector can read `var test = request(app).post('/')` as a test declaration and its `.set/.write/.expect/.end` calls as gap evidence. Verified example: `express/test/express.json.js#it@132` — `should 413 when over limit with chunked encoding`, whose body ends `test.expect(413, done)` — is reported FAIL with `assertion_count=0` (`B-reports/express--test_express.json.js.json` — external artifact — not in repo, test_id `...#it@132:0`; corpus source `express/test/express.json.js` — external artifact — not in repo).
- **Known false-negative cause 2 — callback-executed assertions.** The 40 `coverage-evidence-missing` rows are INDETERMINATE (`assertion is inside a callback; callback execution cannot be established statically`), **correctly NOT FAIL** — a recognized assertion whose execution cannot be established statically is not a proved zero.
- **Mislabel honesty.** A FAIL here means **"no recognized assertion"**, not "no assertion". Local-variable supertest chains are recognized, so that cause is closed for the in-file shape; the bucket stays a known false-negative bucket pending the deferred external re-measure, not a precision measurement.
- **Named follow-up: recognition LANDED.** The `supertest-chain assertion recognition` unit landed: `isSupertestChain` (`src/adapters/typescript/support.ts`) now resolves a non-`expect` root identifier to its enclosing `VariableDeclaration` initializer and re-walks that initializer's chain for an HTTP verb (`SUPERTEST_HTTP_METHODS`), so local-variable supertest chains (`const test = request(app).post('/'); test.expect(413)`) are recognized. Residual zero-assertion FAILs are unchanged; the external 86-FAIL census re-measure is deferred to a later named unit.

**Source:** fresh re-measure (2026-12-14) over the tracked corpus manifest (14 entries; clones present) — fresh-baseline artifacts (Markdown/JSON); external B census (86 + per-repo split, verbatim reasons; bucket + FAIL table + supertest note; `#it@132:0` FAIL — external artifacts — not in repo, cited as history, not re-measured); `src/adapters/typescript/capabilities.ts` (`SUPPORTED_ASSERTION_FORMS`); `src/adapters/typescript/support.ts` (`isSupertestChain`, `SUPERTEST_HTTP_METHODS`, `CUSTOM_HELPER_NAME_PATTERNS`, `UNSUPPORTED_ASSERTION_NAMESPACES`); frozen decision (Q9 = B-conditional).

---

## 33. `.cjs` Is Claimed by the TypeScript Adapter

The TypeScript adapter claims `.cjs` (`extensions` in `src/adapters/typescript/adapter.ts`), so a CommonJS test file resolves to `typescript-jest-adapter` at the extension layer instead of `UNSUPPORTED` / `no adapter matched`. The declared decision: add `.cjs` rather than document `.cjs` as out-of-scope UNSUPPORTED.

- **Why the claim is safe.** The collector applies no extension gate — it parses any path it is given (`src/adapters/typescript/collector.ts`) — so `extensions` is a dispatch CLAIM, not an analysis filter. `.cjs` source is CommonJS, parsed as `ScriptKind.TS` (the JSX heuristic matches only `/\.(jsx?|tsx?)$/`).
- **Honest outcome, not a PASS.** A `.cjs` smoke test with bare `test(...)` and node `assert` derives the framework as `mocha` (bare-global, no `expect`) and `assert` is a detected-but-unsupported namespace (§30), so the file is `SUCCESS` / `PARTIAL` with `assertion_count` UNKNOWN and CT-INT-001 **INDETERMINATE**. The ruling makes the file ANALYZED; it does not extend the assertion vocabulary.
- **Pinned by** `tests/adapters/adapter-contract.test.ts` (`.cjs` claimed), `tests/adapters/registry-integration.test.ts` (`.cjs` → `extension` / `typescript-jest-adapter`), and fixture `case-57-cjs-extension/`.

**Source:** `src/adapters/typescript/adapter.ts` (`extensions`), `src/adapters/registry.ts` (`resolveAdapter` extension layer), §30 (assert namespace), `case-57-cjs-extension/sample.expected.json` (derived from a real `collectAnalysis` run).

---

## 34. Custom-Helper Calls Outside the Declared Test-Body Scope

A1, verbatim (`docs/supported-syntax.md`, "Cross-file helper resolution: out of scope" bullet): "**Cross-file helper resolution: out of scope.** A call like `expectValidUser(id)` is recorded as an unsupported form with reason `custom assertion helper is out of the declared test-body scope` — never silently dropped." The external census B re-aggregation (external artifact — not in repo) contains exactly **33** such pure custom-helper rows (per-repo table) across **4 repos**: redux 23, react 6, axios 3, apollo-server 1. All 33 are **INDETERMINATE** verdicts with `coverage.status` PARTIAL — **never FAIL**. (The census's 86 FAILs are all `CT-INT-001: assertion_count=0 <= 0`; none involves a custom helper.)

- **Representative helper patterns.** Each row is a direct call inside a test body: `assert(response.body.kind === 'single')` (apollo-server, 1 row), `expectAdapterFailurePreserved` (axios, 3 rows), `assertConsoleErrorDev([...])` (react, 6 rows in one file), `expectTypeOf(...)` (redux, 23 rows across five `.test-d.ts` files).
- **Capability gate.** Every row maps to A1: resolving a custom helper is `custom_helper_resolution: UNAVAILABLE` (`src/adapters/typescript/collector.ts`); no row is the A1 "test body passed as an identifier" case.
- **Declared decision: keep out-of-scope.** These 33 rows stay INDETERMINATE/PARTIAL as the honest remainder; no src/ change is warranted. A "relax for local helpers" unit (enable `custom_helper_resolution`, so rows whose only gap is the helper can tip toward COMPLETE/PASS) is a possible future design unit: not scheduled.

**Source:** external census (33-row table per-repo split; bucket baseline "33 custom-helper-out-of-scope" against 86 zero-assertion FAILs — external artifacts — not in repo); `docs/supported-syntax.md` (cross-file helper resolution bullet); `src/adapters/typescript/collector.ts` (`custom_helper_resolution: UNAVAILABLE`).

---

## 35. Nested-Block Assertions: Loop Establishment Shipped

Anchor A's straight-line rule 3, verbatim (`src/adapters/typescript/collector.ts`, `scanTestBody` rule list):

> 3. it is not nested inside a block or control-flow construct (`if`,
>    `else`, loop, `try`/`catch`/`finally`, `switch`, `do`, labeled
>    statement) — those may or may not run, and which is not establishable
>    without control-flow analysis, which milestone-1 does not do;

An assertion failing that rule is **unestablished**: it is not counted, `coverage.status` is `PARTIAL`, `evidence.assertion_count.availability` becomes `UNKNOWN`, and CT-INT-001 yields **INDETERMINATE** — never FAIL (§1, §11). The reason string is `assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically` (`REASON_NESTED_BLOCK` in `src/adapters/typescript/collector.ts`); the walk that applies it is `isControlFlow` (`src/adapters/typescript/collector.ts`).
**Reversal (2026-12-08).** The frozen "zero src/ change" remainder is reversed for loop-nested assertions: establishment ships as a mechanism under hybrid hard-ordering, not as control-flow analysis.

- **D1 candidate supply (per-language recognizers, never a verdict).** A loop-nested assertion whose loop has a static non-empty proof and a recognized in-loop `expect` carries the loop-candidate reason `assertion is inside a loop with a statically non-empty iterable; execution cannot be established without run proof (candidate supplied for execution-proof adjudication)` — verbatim-identical in both adapters (`src/adapters/typescript/collector.ts`, `REASON_LOOP_CANDIDATE`; mirrored in `src/adapters/python/support.ts`). Recognized forms: TS `for-of`/`for-in` over non-empty literal collections, index-`for` over literal bounds, `while` with literal bounded count; Python `for` over literal list/tuple/dict, literal-bounded `while`. Recognizers supply candidates only — they never set `established` or a verdict.
- **D2 central `execution_proof` adjudication (new evidence kind, ADR-048; additive-only schema policy — 0.5-era; current `REPORT_SCHEMA_VERSION` is `0.6`).** A per-declaration `execution_proof` record (`src/providers/coverage.ts`, `executionProofRecord`) carries the Tier-1 preconditions — per-declaration coverage under `per_test_run` attestation, self-coverage mapping, single-declaration span, revision match. Valid proof **and** in-loop expect (Q3 require-both) → the covered unestablished assertion is downgraded to established and CT-INT-003 PASS; a stale/mismatched-revision proof is Tier-2/3 UNKNOWN and establishes nothing (UNKNOWN ⇒ no value); no proof → legacy verdicts byte-identical. Consumed only by CT-INT-003 `local_decision` via the evidence map (`src/rules/ct-int-003.ts`). Kill-switch (Q4): per-rule config override `{"rules": {"CT-INT-003": {"execution_proof": false}}}`, default ON for one cycle (`src/core/config.ts`).
- **Python UA parity (Q7).** The Python adapter now emits the `unestablished_assertion` signal (per-declaration `unestablished_assertions {count, reasons}`, emitted only when count > 0; `src/adapters/python/collector.ts`, `testEvidence`), so CT-INT-003 is decidable on Python: loop assertions are **FAIL without proof** (count > 0), not the pre-parity INDETERMINATE-via-absent-evidence.

**Remaining limits (honest remainder, now narrower):**

- **Any callback stays unestablished** — `forEach` and every other callback form routes to `REASON_CALLBACK` before loop classification, and the proof layer (conservative reading of ADR-048 §7) establishes only loop-candidate reasons: callback + valid proof still FAIL.
- **Python comprehensions / generator expressions stay unestablished** — trip count not observable through comprehension syntax; they are outside `PYTHON_LOOP_TYPES` (`src/adapters/python/collector.ts`) and outside the TS candidate forms.
- **Multi-declaration Tier-2/3 proof emission pinned** — cases 10 (fresh tier2) and 11 (stale tier3) in `tests/cli-plan-d-proof.test.ts` (shipped 9ca0e75) pin multi-declaration scoped proof degrading to Tier-2/Tier-3 UNKNOWN → INDETERMINATE x2, so the multi-declaration scoped-proof degradation has a permanent test.
- **python3-ast fallback substrate emits no UA signal** — the stdlib-ast fallback omits the `unestablished_assertions`/candidate fields (flattens nesting), so CT-INT-003 is INDETERMINATE on that substrate (required evidence absent).

**Follow-up (2026-12-08): static identifier-iterable path (DIRECT tier).** The honest remainder narrows further: an identifier or member-expression loop (`info`, `out.changedFunctions`) backed by a preceding straight-line **strict size assertion** in the same declaration is now established via the DIRECT-tier `execution_proof` record (provenance `DIRECT`, `source_tier: 'direct-static-size'`; ADR-048 amendment) — **no coverage artifact required**. Qualifying forms: TS `toBeGreaterThan(0)` / `toBeGreaterThanOrEqual(1)` / `toHaveLength(n>0)` / `not.toHaveLength(0)` / `.length toEqual(n>0)`; Python `len > 0` / `len >= 1` / `len == n (n>0)` on a local identifier. Any write/reassign, alias-copy mutation, shadowed binding, or mutating method call on the binding between the size assert and the loop; a conditional size assert; and a size assert inside the loop body all revert the candidate to `REASON_NESTED_BLOCK` (unestablished). **Not established, documented unsupported:** TS index-for `i < arr.length` bound form (G2); TS `for-in` over `Object.keys(...)` and Python `len(obj.items)` member forms (G3). **CT-INT-001 unchanged on TS identifier loops (G1):** the DIRECT proof is consumed only by CT-INT-003 — the INT-001 established count still excludes the in-loop assertion, so CT-INT-001 stays INDETERMINATE there (pinned in `tests/cli-plan-d1-identifiers.test.ts`). Callbacks (`forEach`), Python comprehensions, and the Tier-2/3 multi-declaration limits above are unchanged.

- **Census datum — misc 108, named split.** The T17 self census (the artifact header names T17; 47 subjects, HEAD `2b7d060`) reports the `misc` bucket — `(nested-block OR custom-helper) AND NOT matcher` — at **108**, split **nested-only 67 / custom-only 37 / both 4** (external artifact — not in repo; disk-verified at audit time; cite-don't-re-measure). The nested-only 67 is this section's actionable remainder; custom-only 37 and both 4 are §34's A1 remainder. The 53 → 108 rise is the documented partition effect of A's bucket definition plus new/changed test code between `d472fea` and `2b7d060`, not a tool regression (`census-after/summary.md`, "Why misc rose while INDET fell" — external artifact — not in repo).
- **Never-FAIL invariant.** No unestablished construct yields FAIL: an unestablished assertion is not a proved zero, so `availability: UNKNOWN` routes to `unknown_evidence_policy` = INDETERMINATE under the step-5 availability guard (`decide` in `src/core/evaluation.ts`; `unknown_evidence_policy` in `src/rules/ct-int-001.ts`). UNKNOWN stays INDETERMINATE.
- **Declared decision (2026-11-22): keep.** Item 8 = documented honest remainder with zero src/ change; semantics unchanged (nested/unestablished -> coverage PARTIAL -> INDETERMINATE, never FAIL). Executability heuristics: attempting to prove nested-block execution statically: rejected as fabricated evidence; Anchor A already states the epistemic limit. The named reason split above is adopted so the bucket is actionable.
- **Reversed (2026-12-08).** The loop execution establishment above has shipped as the D1 + D2 mechanism; the remainder narrows to the limits listed above. The 2026-11-22 "keep" decision stands as historical record only.

**Source:** `src/adapters/typescript/collector.ts` (`scanTestBody` Anchor A rule 3 verbatim, `REASON_NESTED_BLOCK`, nested-block walk, `isControlFlow`, `REASON_CALLBACK`, `REASON_LOOP_CANDIDATE`), `src/core/evaluation.ts` (step-5 availability guard in `decide`), `src/rules/ct-int-001.ts` (`unknown_evidence_policy: INDETERMINATE`), `docs/supported-syntax.md` (A7 table row), external census (misc 108 split + partition note — external artifact — not in repo), historical item-8 record, `docs/adr/ADR-048-execution-proof-kind.md` (`execution_proof` kind + Tier-1 preconditions), `tests/cli-plan-d-proof.test.ts` (18 pinned proof cases), §1, §11, §34.

---

## 36. TSX Parse Failures Surface as Report-Level FAILED + stderr Warning

A `.tsx` test file whose source the TypeScript parser rejects is a **report-level FAILED entry**, exactly as before: `analysisStatus: FAILED`, `evaluationStatus: FAILED`, `ruleResults: []`, `testResults: []`, `schemaVersion` 0.6 and the report envelope unchanged (ADR-042). A file-level human-readable warning on stderr is added: one line per file, no new report fields:

```
checktest: TSX parse failure: <file path>: parse diagnostics (N): TS<code> <message> (line L); …
```

- **Seam.** `runAnalysis` computes an optional `warning` string (`tsxParseWarning` in `src/cli.ts`) from the collector's own `parse diagnostics …` reason and returns it as data; `main` writes it to the existing `process.stderr` channel. The analysis itself is I/O-free, but the `check` path is not: the verdict run log is written by default unless `--no-log` (§46). The warning is derived from `formatParseDiagnostics` (`src/adapters/typescript/collector.ts`), so the report reason and the stderr line cannot drift.
- **Scoped to `.tsx`.** A `.ts` parse failure (fixture `case-11-collector-failure/broken.test.ts`) keeps the long-standing contract "a FAILED test is reported in the JSON — never on stderr" (`tests/cli.test.ts`, case-11). The new warning fires only for a `.tsx` path whose analysis is FAILED with a `parse diagnostics` reason.
- **Census datum — 10 FAILED files.** External census B (external artifact — not in repo) reports **10** TSX parse FAILED files, all in the report-level bucket and excluded from the 776 test-level `ruleResults`: styled-components 2 (`commit-order.test.tsx` TS1109 line 638 — the census row carries no diag count for that file; `modern-css.test.tsx` TS1005 line 1032, 8 diags), query 5 (`useMutationState.test.tsx` TS1005 line 256, 25; `usePrefetchInfiniteQuery.test.tsx` TS1109 line 33, 38; `useQueries.test.tsx` TS1109 line 69, 35; `fine-grained-persister.test.tsx` TS1109 line 30, 12; `useMutation.test.tsx` TS1005 line 68, 155), zustand 3 (`persistAsync.test.tsx` TS1005 line 285, 14; `middlewareTypes.test.tsx` TS1109 line 47, 286; `basic.test.tsx` TS1109 line 225, 3). Under this ruling the 10 stay FAILED; the warning only makes the parse diagnostics visible on stderr.
- **Parse-level, not TSX-per-se.** The same zustand repo has 4 TSX SUCCESS rows (`persistSync.test.tsx`, `immer.test.tsx`, `subscribe.test.tsx`, `vanilla/subscribe.test.tsx` — census notes' zustand block, external artifact — not in repo) — identical extension, clean parse. The failures are TSX grammar diagnostics, not a TSX-specific incapability.
- **Pinned by** `tests/cli.test.ts` (T6: exit 2, FAILED report entry unchanged, stderr names the file and the first `TS<code>`).

**Source:** external census (10-file catalog + verbatim diagnostic codes + census buckets — external artifacts — not in repo; the 4-zustand-TSX-SUCCESS contrast rows live in the census notes' zustand block), `src/cli.ts` (`tsxParseWarning`, `runAnalysis` warning return, `main` stderr write), `src/adapters/typescript/collector.ts` (`formatParseDiagnostics`, collector parse-failure seam), §33.

---

## 37. Source-Touch Contract — Static-Read-Only Analysis vs External Stryker

**CheckTest analysis is static-read-only.** The TypeScript adapter parses the test file via AST (`src/adapters/typescript/collector.ts`); the coverage and mutation providers only READ report files from disk (`src/providers/coverage.ts`, `src/providers/mutation.ts`); `doctor`/`explain` never write files. The analysis pipeline creates, edits, or deletes nothing. One default exception: the `check` path writes a best-effort verdict run log — `.checktest/runs/*.json` + `.checktest/index.jsonl`, plus a one-time `.gitignore` append — unless `--no-log` is given (§46); `--provenance` additionally writes a manifest. No tracked source file is ever edited or deleted.

**Battery precedent.** The five-rule battery replayed against the CheckChange and Engram checkouts ended with **0 tracked-file modifications in both foreign repos** . That is the observed contract, not a promised guarantee.

**The mutating component is external Stryker.** CheckTest never runs Stryker; it only reads a Stryker report the user produced (`--mutation-report`). Stryker is the tool that instruments and rewrites source files, so the safe-area question belongs to the user's mutation workflow, not to CheckTest's analysis path.

**Shipped helper.** `checktest mutation-sandbox init [--dir <path>]` prepares the safe area:

- creates a gitignored sandbox directory `.checktest-sandbox/` in the target repo;
- writes `.checktest-sandbox/stryker.config.json` bound to that sandbox (`tempDirName: ".checktest-sandbox/stryker-tmp"`, `inPlace: false`, `ignorePatterns` including `.checktest-sandbox/**`; no `testRunner`, no `mutate` — runner-agnostic and minimal);
- **verifies the guard it prints**: `initMutationSandbox` reads the written config back and enforces `inPlace: false` through `verifyStrykerConfigGuard` (`src/sandbox/init.ts`) — a config without `inPlace: false` throws instead of returning — and `runMutationSandbox` (`src/sandbox/cli.ts`) prints the verified guard (human `Guard:` line, JSON `guard` field) so the printed claim is checkable against the file on disk;
- for CheckTest's own repo, ensures the `.gitignore` entry `.checktest-sandbox/` (idempotent);
- for a FOREIGN repo, PRINTS the required `.gitignore` line and leaves the foreign `.gitignore` byte-identical — it never silently appends to a tracked file in a repo this unit does not own (a foreign repo with no `.gitignore` gets none created);
- returns a blessed `strykerCommand` with the config path **positional**: `npx stryker run .checktest-sandbox/stryker.config.json` (`strykerCommand` in `initMutationSandbox`). The `--configFile` long flag is rejected by stryker 10.1.1 (`error: unknown option '--configFile'`, §41) and appears nowhere in the printed/returned command;
- the sandbox dir is excluded from jest collection: `.checktest-sandbox/` is in `testPathIgnorePatterns` (`jest.config.js`), so a sandbox copy of the suite can never break a naive jest run.

**No enforcement claim.** The helper prepares a directory and a config; it does not run Stryker, does not watch provenance, and does not guarantee anything about where the user's mutation tooling actually runs. Framing constraint (binding, from the ruling record): CheckTest analysis is read-only; the sandbox is where the user's external mutation tool should run.

**Foreign-repo caveat (battery finding).** In the battery, CheckChange's `.gitignore` covered `.stryker-tmp/` natively, while Engram's did NOT — residue had to be removed by hand. A foreign repo without an ignore entry will show `.checktest-sandbox/` as untracked; add the printed line before running mutation tooling there.

**Source:** `src/sandbox/init.ts` (`initMutationSandbox`, `buildStrykerConfig`, `verifyStrykerConfigGuard`, `isOwnRepo`, `strykerCommand`), `src/sandbox/cli.ts` (`runMutationSandbox` — guard print, JSON `guard` field), `src/cli.ts` (dispatch only), `jest.config.js` (`testPathIgnorePatterns` — sandbox-dir ignore), `tests/cli-mutation-sandbox.test.ts` (dir creation, config content, printed guard + positional `strykerCommand`, guard-verification seam, own-repo append / foreign print-or-confirm with byte-identical foreign `.gitignore`, jest ignore entry) (battery precedent: 0 tracked-file modifications), `node_modules/@stryker-mutator/core/schema/stryker-schema.json` (`tempDirName`, `inPlace`, `ignorePatterns`; `workingDir` is not a Stryker core option and is deliberately absent).

> **Section-numbering gap:** this document's section numbers skip §38–§39 (never issued). Section numbers are stable external anchors used by links and history — do not renumber.

## 40. Re-derivation and provenance (outputs terminal)

CheckTest reports are terminal outputs, not inputs. A report is the serialized result
of one deterministic analysis of one input file; feeding a report back as an input
(`--from-report`) is not supported and would break the determinism and
schema-stability contracts (ADR-042, ADR-035).

**Re-derivation recipe.** To reproduce a run, keep the inputs and re-run:

1. Preserve the test file analyzed (its path is `test.file` in the report).
2. Preserve every external evidence report attached via `--coverage-report` /
   `--mutation-report`. Their paths and sha256 are recorded in the provenance
   manifest's `external_evidence` block when `--provenance` was used.
3. Re-run the command recorded in the provenance manifest's `command` field with
   the same flags. The manifest's `input.sha256` must match the preserved test
   file; a mismatch means the input changed and the verdict may differ — that is
   correct, not a defect.
4. Outputs are byte-identical when inputs, flags, and CheckTest version match.

**If inputs are lost.** The manifest records that they are gone (sha256 mismatch or
missing file) but cannot reconstruct the original verdict. Preserve inputs; this
is a documentation contract, not an engine feature.

**Source:** `src/provenance.ts` (`buildProvenanceManifest`, `writeProvenanceManifest` — `command`, `input.sha256`, `external_evidence` block; write-only: no manifest reader found within searched scope `src/`); `docs/adr/ADR-042-no-verdict-json-envelope-additive-0-5.md`; `docs/adr/ADR-035-closed-evidence-vocabulary-minimal-envelope-change.md`; `docs/development-path.md` (Decision: Option B — keep inputs, outputs terminal, decline `--from-report`).

---

## 41. Scoped mutation-score measurement recipe (on-demand)

The measured-dispatch experiment is CLOSED. The proven scoped invocation is kept as an on-demand command; no cron/schedule is ever added. The measuring workflow `.github/workflows/stryker-dispatch.yml` stays in place as a workflow_dispatch-only tool — header comment carries the ruling, YAML body byte-identical.

**Pinned scoped invocation.** Run from the CheckTest checkout root:

```
npx stryker run stryker.config.json --mutate "src/core/coverage-math.ts" -c 1
```

- `stryker.config.json` is passed as a config **PATH positional** (`stryker run [options] [configFile]`). The `--configFile` long flag is **rejected** by stryker 10.1.1 (workflow header comment, `.github/workflows/stryker-dispatch.yml`).
- `-c 1` concurrency 1; one scoped file: the LEDGER reference run shape (external artifact — not in repo; 67/68 killed, score 0.9852941176470589, file `src/core/coverage-math.ts`).
- `disableTypeChecks` string form is already set in `stryker.config.json` (`disableTypeChecks`).

**Pins.** `@stryker-mutator/core` and `@stryker-mutator/jest-runner` at `^10.1.1` in `package.json` (the two `@stryker-mutator/*` dependency entries); versions resolved from `package-lock.json` on the runner (datum step prints core/jest-runner versions).

**Full-suite excluded.** The tracked `stryker.config.json` mutate scope `src/**/*.ts` (full suite) is deliberately NOT used: it SIGSEGV'd at 446/4877 mutants (~3h4m) per the workflow header comment (`.github/workflows/stryker-dispatch.yml`). Scoped single-file measurement is the proven, cheap shape (~4.5 min including install+build).

**Freshness flag pairing.** `--mutation-source-revision` must equal the FULL sha of cwd `git HEAD`; a short revision trips the freshness guard → CT-MUT-001 INDETERMINATE .

**Opt-in sandbox run recipe.** The scoped shape above can be run through the shipped mutation sandbox so Stryker's temp/copy directory lives inside the gitignored sandbox (`tempDirName: .checktest-sandbox/stryker-tmp`, `inPlace: false` from `buildStrykerConfig` in `src/sandbox/init.ts`) instead of the default `.stryker-tmp`. On-demand only — no schedule/cron exists anywhere in this flow, and CheckTest never runs Stryker. Run from the repository root (for a foreign repository, add the printed `.checktest-sandbox/` gitignore line yourself — §37):

```sh
checktest mutation-sandbox init
npx stryker run .checktest-sandbox/stryker.config.json --testRunner jest --mutate "src/core/coverage-math.ts" -c 1
REV=$(git rev-parse HEAD)
checktest check --test tests/core/coverage-math.test.ts --type UNIT --rule CT-MUT-001 \
  --mutation-report reports/mutation/mutation.json \
  --coverage-map "tests/core/coverage-math.test.ts=src/core/coverage-math.ts" \
  --mutation-source-revision "$REV"
```

- **Config PATH positional.** stryker 10.1.1 rejects the `--configFile` long flag (`error: unknown option '--configFile'` — same constraint as the pinned invocation above); pass `.checktest-sandbox/stryker.config.json` as the positional `[configFile]` argument. The `strykerCommand` string printed by `mutation-sandbox init` (`initMutationSandbox` in `src/sandbox/init.ts`) IS that positional invocation — `npx stryker run .checktest-sandbox/stryker.config.json` — so the printed command never carries `--configFile`.
- **Project-specific flags.** The sandbox config deliberately carries no `testRunner` and no `mutate` (both stay project-specific); supply them on the command line. `--testRunner jest` resolves the jest config from `jest.config.js` when `jest.configFile` is unset (jest-runner `resolveJestConfigFilePath`), and `disableTypeChecks` defaults to `true` (Stryker schema), matching the pinned invocation's intent. Substitute your own runner/mutate scope outside this repository.
- **Report path.** The json reporter (enabled by the sandbox config's `reporters: ['progress', 'json']`) writes Stryker's default `reports/mutation/mutation.json` (`jsonReporterOptions.fileName` schema default).
- **Rule and type selection.** The default rule is CT-INT-001, so CT-MUT-001 must be named via `--rule CT-MUT-001`; CT-MUT-001 declares UNIT + COMPONENT only, so without `--type UNIT` (or another declared UNIT/COMPONENT type) applicability is undecidable → INDETERMINATE.
- **Mapping.** The file-level `mutation_score` record resolves for the analyzed test file via `--coverage-map <test>=<source>` (`applyMutationReport` in `src/providers/mutation.ts`); without a mapping the record stays UNKNOWN (`no mutation data for <file>`) → CT-MUT-001 INDETERMINATE.
- **Why the FULL HEAD.** `--mutation-source-revision` must be the FULL `git rev-parse HEAD` sha (40 hex), never an abbreviated SHA. The provider compares it by strict string equality against the analyzed revision, which is itself resolved by `git rev-parse HEAD` (`detectAnalyzedRevision` in `src/cli.ts`). A 7–40 hex short SHA passes flag validation (`isValidGitRevision` in `src/cli.ts`) but can never equal the analyzed 40-hex sha → mismatch → the `mutation_score` record is emitted with `availability: UNKNOWN`, no value, and coverage `UNAVAILABLE` (`buildRecord` in `src/providers/mutation.ts`) → CT-MUT-001 INDETERMINATE — never a score of zero, never FAIL from a stale or abbreviated revision. Observed on this repository: full HEAD → `CT-MUT-001 PASS | CT-MUT-001: mutation_score=0.9852941176470589 >= 0.5` (exit 0); the same command with `git rev-parse --short HEAD` → INDETERMINATE with reason `mutation report revision 8b836c5 does not match analyzed revision 8b836c5d20da82e9e46342b7e8df420e3bdaa0db`.
- **External evidence, read-only.** The report is consumed only as `Provenance.EXTERNAL` evidence (`applyMutationReport` in `src/providers/mutation.ts`); missing, unmapped, or revision-mismatched reports stay UNKNOWN → INDETERMINATE, never zero.

**Source:** `src/sandbox/cli.ts` (`runMutationSandbox`, `MUTATION_SANDBOX_USAGE`), `src/sandbox/init.ts` (`initMutationSandbox`, `buildStrykerConfig`, `strykerCommand`), `src/cli.ts` (`detectAnalyzedRevision`, `isValidGitRevision`, `--mutation-report` / `--mutation-source-revision` / `--coverage-map` / `--rule` / `--type` parsing), `src/providers/mutation.ts` (`applyMutationReport`, `buildRecord`, `isUnavailableRevision`), `src/rules/ct-mut-001.ts` (threshold + applicability); Stryker 10.1.1 CLI (`stryker run --help` positional `[configFile]`; `error: unknown option '--configFile'`), `@stryker-mutator/jest-runner` (`resolveJestConfigFilePath`), Stryker schema (`jsonReporterOptions.fileName` default `reports/mutation/mutation.json`, `disableTypeChecks` default `true`); README.md Mutation sandbox section.

**Scores are re-derivable.** Mutation scores are not recomputed from reports; they are re-derived from stored CheckTest report evidence — the killed/survived/timeout/noCoverage breakdown persists in report JSONs (see limitations §40 Re-derivation and provenance; datum ).

**Measured CI datum.** Run 44968057090 (GitHub run — external artifact — not in repo; workflow_dispatch @0d14395, job `stryker-measure`, success): wall 4m10.694s, exit 0, score 0.9852941176470589 = 67/68 killed — IDENTICAL to the local baseline; runner-deterministic; survived mutant `src/core/coverage-math.ts:27` ConditionalExpression → `false` (known local-equivalent survivor). Report artifact `stryker-dispatch-report.zip` 130435B → extracted `mutation.json` 817575B (external artifact — not in repo). Point at `.github/workflows/stryker-dispatch.yml` as the on-demand (workflow_dispatch-only) tool. No schedule/cron ever.

**Source:** `.github/workflows/stryker-dispatch.yml` (header comment: scoped recipe, config-path positional, `--configFile` rejected, full-suite SIGSEGV precedent, pins); `package.json` (`@stryker-mutator/core` + `@stryker-mutator/jest-runner` `^10.1.1` declarations); GitHub run 44968057090 datum: wall/exit/score/survived-mutant (external artifact — not in repo); §40 (this document, re-derivation contract).

## 42. Framework-Unknown Owner-Action Guidance

Cross-reference: §31 (framework boundary reversed: `bun` added to `SUPPORTED_FRAMEWORKS` in `src/adapters/typescript/capabilities.ts`). This section is NON-BOUNDARY-EXPANDING for unknown-framework files: it adds no adapter, changes no `SUPPORTED_FRAMEWORKS` list here, widens no detection or manifest heuristic, and makes no schema change. §31's verbatim reason string is now `framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]`, reversed from `[jest, vitest, mocha].

When a report shows `analysisStatus: UNSUPPORTED` with reason `framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]; owner_action=declare_supported_framework` (the marker is documented below), the owner action is:

- **Run the test file under a supported test runner** — add a `jest`, `vitest`, `mocha`, or `bun` manifest/import so framework detection resolves to a supported framework (`bun` via the `bun:test` branch in `detectFrameworkDetail` in `src/adapters/typescript/support.ts`). Jest/Vitest/Mocha/Bun are the supported runners (§31).
- **Other frameworks are reported UNSUPPORTED by design.** There is no adapter and no widening planned beyond `bun`; this is the declared boundary, not a gap to close.
- Do not expect a heuristic or manifest fallback to paper over an unsupported framework — detection stays strict.

**Source-side string (verified live).** `unsupported` in `src/adapters/typescript/collector.ts` builds the reason by joining `SUPPORTED_FRAMEWORKS` (`framework '${framework}' is outside the supported framework list [${SUPPORTED_FRAMEWORKS.join(', ')}]`), so it now emits the 4-entry list `[jest, vitest, mocha, bun]` — no divergence from §31/§42 docs exists. `bun` imports never reach `unsupported`: they resolve to framework `bun` at detection in `detectFrameworkDetail` (`src/adapters/typescript/support.ts`).

**Machine-parseable owner-action token.** A framework-unknown `UNSUPPORTED` reason now
ends with a structured marker, so tooling can read the owner action without parsing prose:

```text
framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]; owner_action=declare_supported_framework
```

Token grammar: the reason is the verbatim supported-framework list (above), followed by exactly one
trailing segment of the form `; owner_action=<token>`, where `<token>` is a `[a-z0-9_]+` identifier.
The only token emitted today is `declare_supported_framework` — the owner action listed above (declare
a supported framework for the file via a manifest or import). Parsers should match
`/; owner_action=([a-z0-9_]+)$/` and ignore a token they do not recognize. The marker is additive
reason text only: no envelope key, no `schemaVersion` change (stays 0.6), and no verdict change —
`UNSUPPORTED` stays `UNSUPPORTED`. It is emitted for framework `unknown` only; a `mixed`-framework
reason and every supported-framework reason keep their existing text with no marker.

**Golden sites.** The 6 golden sites (`tests/adapters/collector.test.ts`, fixtures `ct-int-001` case-10/-15/-26/-47/-61) use substring `reason_contains` checks that stop before the bracketed list, so they stay green with the 4-list and remain untouched. `tests/adapters/collector.test.ts` also pins the token: the reason starts with the verbatim list and ends with `; owner_action=declare_supported_framework`, and no marker appears for `mixed` or supported frameworks.

**Measurement datum.** v3 census (external artifact — not in repo): 13 framework-unknown rows / 13 files — Splash 9, agent-errors 4.

**Source:** v3 census: 13 framework-unknown rows/13 files — Splash 9, agent-errors 4 (external artifact — not in repo); §31 (this document); `src/adapters/typescript/collector.ts` (`unsupported` reason build, appends `OWNER_ACTION_DECLARE_FRAMEWORK`); `src/adapters/typescript/capabilities.ts` (`SUPPORTED_FRAMEWORKS`); `tests/adapters/collector.test.ts` (token pins).

## 43. Per-Declaration Coverage Attribution Behind a Flag

The CLI flag `--per-declaration-coverage` (default off; absent/false ⇒ behavior byte-identical to pre-Option B) introduces per-declaration `line_coverage` attribution behind a tiered model documented in `docs/adr/ADR-045-per-declaration-coverage-attribution.md`:

- **Tier 1 (numeric KNOWN):** per-declaration covered-line count under per-test-run attestation + declared `--source-revision` == analyzed revision + KNOWN+COMPLETE mapped target + self-coverage (`mappedTo === analyzed file`) + exactly one declaration + span intersection (`intersectLines(covered, declLine, Infinity)`, covered lines at or above the declaration line).
- **Tier 2 (value undefined + UNKNOWN):** exact mapping + revision KNOWN but any Tier-1 precondition missing (cross-file mapping, multi-declaration same file, missing `--per-test-run`); reason `run-scoped file-level coverage, not per-test-causal (...)`. Shared-line double-counting → fail-closed, no numeric.
- **Tier 3 (UNKNOWN, cause-named reason):** mapped target missing/unavailable/mismatched/no declared revision; value undefined, reason names the failure.

Coverage is run-scoped FILE-LEVEL evidence reported per declaration, **not** declaration-scoped proof; there is no cross-file span intersection (coordinate spaces differ between the mapped production file and the analyzed test file — repro B rejected). The per-test-run body-level contract in §35 (nested-block assertions stay INDETERMINATE) was REVERSED for loop-nested assertions on 2026-12-08 (candidate supply + central `execution_proof`); the rejection of static executability heuristics stands only for the non-loop remainder (callbacks, Python comprehensions, conditional bodies). Coverage evidence remains run-scoped/file-level; per-declaration attribution upgrades loop-nested (not arbitrary nested-block) semantics.

Evidence ceiling (ADR-045, Context section — the ADR has no numbered sections): per-declaration coverage values are run-scoped FILE-LEVEL evidence of the mapped file; line intersection is not proof of test causality and never a cross-file span intersection, so a per-decl numeric is never declaration-scoped proof.

When `--per-declaration-coverage` is absent or false, the advisory/scoped branches are untouched and output is byte-identical to the pre-Option B baseline (no numeric per-decl record beyond the existing scoped path). Revert = drop the flag; no data migration (additive records only; no new EvidenceType, Availability member, envelope field, or `schemaVersion` change — stays 0.6).

**Source:** `docs/adr/ADR-045-per-declaration-coverage-attribution.md` (full decision, alternatives considered, drift gate); `src/providers/coverage.ts` (`attributedPerDeclarationRecord` Tier 1/2/3, `toCoveredLineNumbers` import from `src/core/coverage-math.ts`); `src/cli.ts` (`--per-declaration-coverage`, `Options.perDeclarationCoverage`).

---

## 44. Python parametrize expansion covers literal values and simple literal arithmetic

`@pytest.mark.parametrize` expansion is **static-literal-only**: a literal list whose elements are literal values or simple literal arithmetic (and list-of-strings argnames) is statically enumerable and expands to `parametrize_case_count` / `parametrize_cases` on the declaration's `assertion_count` record. **Simple literal arithmetic** is binary `+` `-` `*` `/` between non-string literal constants (`int`, `float`, `bool`, `None`, including unary-signed variants and literal-const identifiers `None`/`True`/`False`); nested arithmetic over literals and parenthesized groups are accepted (the python3-ast substrate has no paren nodes). Exponentiation (`**`), strings (`"a"+"b"`), calls, and names of unknown value do not qualify. A comprehension, a variable element, a mixed `[1, unknown_var, 3]` list, `indirect=True`, `indirect=<non-literal>`, non-literal argnames, non-list argvalues, or missing argvalues stay **unexpanded**: no `parametrize_*` keys, `assertion_count.value` stays `1` for a body with exactly one assertion (the unexpanded form adds no per-case multiplication; a `pass` body keeps its own count of `0` — the claim is about the single-assert case and is unpinned by tests), and a verbatim `unclassified_constructs.reasons` entry is emitted (`'non-literal parametrize values'`, `'mixed literal/non-literal parametrize values'`, `'indirect=True parametrize'`). `indirect=False` is treated as not-indirect and still expands. The declaration identity `<file>#<name>@<line>` is unchanged (the shipped test id carries a `:<index>` suffix — §26); no per-case `TestScopeResult` is fabricated. The classification pair is implemented in both substrates (native tree-sitter `isLiteralArithmetic` / `isLiteralElement` and the `AST_SCRIPT` embedded-Python `is_literal_arithmetic` / `is_literal_element`) and pinned by native-vs-fallback parity tests.

**Source:** `src/adapters/python/collector.ts` (`countAsserts` native + `AST_SCRIPT` parametrize classification, `isLiteralArithmetic` / `isLiteralElement`), `src/adapters/python/support.ts` (verbatim reason strings); proven by `tests/adapters/python/parametrize-expansion.test.ts` (non-literal / mixed / indirect / stacked-literal cases plus literal-arithmetic and substrate-parity cases) and `tests/adapters/python/parametrize-classification.test.ts` (all `C5 §2` branch rows); fixtures `tests/adapters/python/fixtures/pytest_non_literal_param.py`, `pytest_indirect.py`, `pytest_mixed.py`, `pytest_stacked_parametrize.py` exist on disk; conformance `CF-PARAM-001` / `CF-PARAM-002` (`docs/conformance/justified-differences.md`).

---

## 45. Python custom-assertion-helper detection: same-file calls and same-file helper bodies

Python custom-assertion-helper detection counts **same-file helper CALLS** (`+1` each on `assertion_count.value`, `availability: KNOWN`, strength `SYNTAX_OBSERVED`, verbatim reason `'custom assertion helper call'` via `CUSTOM_HELPER_REASON`) and resolves the **same-file helper bodies** for those counted calls: each direct assert-form node in a same-file helper's body (traversal mirrors `bodyHasDirectAssert`) adds `+1` with strength `SYNTAX_OBSERVED` (never `EXECUTION_ESTABLISHED`). Cross-file/conftest helpers remain out of scope (`custom_helper_resolution: UNAVAILABLE`, `src/adapters/python/collector.ts`). A name mention in a string literal or docstring is not a call and stays uncounted; an unresolved simple-name call (`check_result(1)`, no conftest) yields `value: 0` with an `'unresolved call'` signal and never a fabricated assertion; builtins, defined names, and local bindings (assignment, `for`, `with-as`, `except-as`, nested def, local import, walrus) are excluded from the unresolved-call signal. Cross-file helper resolution remains out of scope (§34 and [Supported Syntax — Python](./supported-syntax.md#python)).

**Source:** `src/adapters/python/collector.ts` (`collectFileDefs`, `countAsserts`, `unresolvedCallReasonForName`, `collectUnclassifiedReasons`), `src/adapters/python/support.ts` (`CUSTOM_HELPER_REASON`, `UNRESOLVED_CALL_REASON`); proven by `tests/adapters/python/helper-detection.test.ts` (GAP-PY-1 helper-call, false-positive guard, GAP-PY-5 unresolved-call, local-name denylist, in-file helper body resolution); fixtures `tests/adapters/python/fixtures/pytest_helper.py`, `pytest_helper_body.py`, `pytest_cross_file.py`, `pytest_fp_guard.py`, `pytest_unresolved_call.py`, `pytest_local_denylist.py` exist on disk; conformance `CF-HELPER-001` (python `assertion_count.value` amended 1 -> 2 for the helper body assert).

---

## 46. .checktest/ run logs are best-effort; retention is unlimited by default

Every `check` run that produces a report (the verdict path, exit 0 or 2, and the no-adapter exit-2 envelope) is logged by default: the full report JSON is written byte-for-byte to `.checktest/runs/<UTC-compact>-<pid>-<rand6>.json` and one pointer line is appended to `.checktest/index.jsonl` (`{ logSchemaVersion: 2, ts, test, rules, exitCode, analysisStatus, evaluationStatus, completeness, adapter, reasonCode?, summary, reportPath, run_identity?, source_revision?, config_fingerprint? }`; `reasonCode` only on the no-adapter path; the trailing three linkage fields are present-only — the report's deterministic `run_identity`, its `repository.revision` as `source_revision`, and its `config.fingerprint` as `config_fingerprint`, omitted when the report does not carry them; provenance contract §2.10). On the first logged run `.checktest/` is appended (idempotently, with the `# CheckTest run logs (per-run, gitignored)` marker) to the repo-root `.gitignore`, so log evidence stays out of versioned history. `index.jsonl` is a convenience pointer — `.checktest/runs/*.json` is the authoritative record.

Log writes are best-effort: a write, prune, or `.gitignore` failure emits a `checktest: warning: ...` line on stderr and never changes the run's exit code, verdict, stdout, or `schemaVersion`. Retention is unlimited by default (no rotation or pruning). Two opt-in flags bound the log directory: `--log-retention <N>` keeps at most N run logs — after a successful write the oldest `index.jsonl` lines are dropped and the run files they point at are deleted (`index.jsonl` line order is write order, so pruning is deterministic); `--log-max <bytes>` caps one log file — a report larger than the cap is logged as a small `{ logTruncated: true, maxBytes, sizeBytes }` JSON stub instead of the full body, so every `runs/*.json` stays parseable. Both default to unlimited, so an invocation without the flags writes byte-identical logs. `--no-log` opts out of both the run write and the `.gitignore` append for that invocation; `CHECKTEST_LOG_DIR` (absolute) overrides the log root for tests, CI, and read-only file systems. See README.md Run logs section.

**Source:** `src/runlog.ts` (`writeRunLog`, `pruneRunLogs`, `RunLogLimits`, `buildIndexLine`, `readLogStatus`, `resolveLogRoot`), `src/gitignore.ts` (`appendGitignoreEntry`), `src/cli.ts` (`--log-max`/`--log-retention` in `parseArgs` + `parsePositiveInt`, `runAnalysis` verdict hook, `main` no-adapter hook, `runDoctorEnv` `logDir`); README.md Run logs section.

---

## 47. Mock-interception unverification: static-analysis boundary

Mock/interception effectiveness is a static-analysis boundary: a test whose assertions depend on a patched or mocked collaborator (TypeScript `jest.fn()` / `jest.spyOn()` / mock bindings or mock-interaction matchers; Python `mock` / `monkeypatch` bindings) cannot have that interception verified by CheckTest. As in [§3](#3-no-runtime-io), the test file is **never executed** — `runtime_execution` is always `UNAVAILABLE` in both shipped adapters (the capabilities block of `src/adapters/typescript/collector.ts` (`capabilitiesOf` — `runtime_execution: UNAVAILABLE`) and the Python equivalent in `src/adapters/python/collector.ts`), so no runtime interception verification is possible. The analysis is flag-only, per the ADR-050 guardrail: no dataflow, control-flow, or loop-trip analysis — the `mock_interception_unverified` signal records only the shape of the dependency, never whether the interception happened.

Semantics: the collectors emit the additive present-only `mock_interception_unverified` side-field (count + per-language diagnostic reasons) only when the count > 0; the integrity rule CT-INT-005 reads it — count 0/absent → PASS, count > 0 → FAIL, severity `warning`, with the non-claim + remedy ("This flag does not prove the patch fails — introduce a DI seam or add an interception self-test"). The flag reports UNVERIFIED interception: it never proves interception happened and never proves the patch fails. Kill-switch `mock_dependency_flag: false` via `--config` (default ON) — documented in [Supported Syntax — Mock interception unverified](./supported-syntax.md#mock-interception-unverified). Decision record: ADR-050.

**Source:** `src/core/evidence.ts` (`mock_interception_unverified` side-field on `EvidenceRecord`; `EVIDENCE_TYPES` `mock_interception_unverified` member), `src/rules/ct-int-005.ts` (`CT_INT_005.local_decision`, `activeMockSignal`), `src/adapters/typescript/collector.ts` (`capabilitiesOf` — `runtime_execution: UNAVAILABLE`; present-only emission), `src/adapters/python/collector.ts` (`capabilitiesOf` — `runtime_execution: UNAVAILABLE`; `testEvidence` present-only emission); [Limitations §3](#3-no-runtime-io); `docs/adr/ADR-050-ct-int-005-mock-interception-unverified.md`.

---

## 48. Loop and nested-block establishment is a static-analysis boundary

Loop and nested-block establishment is a static-analysis boundary in the [§3](#3-no-runtime-io) sense: the test file is **never executed** — `runtime_execution` is always `UNAVAILABLE` — so the D1 loop recognizers can only _supply_ a candidate (loop with a statically non-empty iterable plus a recognized in-loop expect), and never set `established` themselves. Clearing a loop FAIL requires an `execution_proof` artifact of one of two tiers: the **DIRECT** static-size record the collector attaches when a preceding straight-line strict size assertion qualifies an identifier loop (no coverage artifact needed), or an admissible **EXTERNAL** per-test-run coverage report (Tier-1 preconditions: attestation + self-coverage + single declaration + revision match; a stale or mismatched-revision proof is INDETERMINATE). An admissible EXTERNAL proof takes precedence over the DIRECT static proof (K6). The two remedy paths, the unsupported-forms list, and the non-claim framing ("establishment not proven", never "the test is wrong") are documented in [Supported Syntax — Clearing a loop FAIL (execution-proof remedies)](./supported-syntax.md#clearing-a-loop-fail-execution-proof-remedies). Decision record: ADR-048.

**Source:** `src/rules/ct-int-003.ts` (`LOOP_CANDIDATE_MARKER`, `isAdmissibleProof`, `local_decision`), `src/adapters/typescript/collector.ts` (`REASON_NESTED_BLOCK`, `REASON_LOOP_CANDIDATE`, `testScopeResult` DIRECT-tier `execution_proof` block, `source_tier: 'direct-static-size'`), `src/adapters/python/support.ts` (`REASON_NESTED_BLOCK`, `REASON_LOOP_CANDIDATE` mirror exports), `src/providers/coverage.ts` (`executionProofRecord`, `preferredExecutionProof`, Tier-1 gate in `applyCoverageReport`), [Limitations §3](#3-no-runtime-io), [Limitations §35](#35-nested-block-assertions-loop-establishment-shipped); `docs/adr/ADR-048-execution-proof-kind.md`.

---

## 49. Provenance and finding identity are additive result-level fields; several qualifiers have no producer yet

P2.4 adds the provenance and finding-identity fields to the JSON report at `schemaVersion` `0.6` as additive, present-only keys: evidence record `evidence_id` (`<scopeKey>:<type>`) and `origin`, location `end_line`/`end_column` (emitted only as a complete pair), finding `evaluation` (`applicability`, `sufficiency`, `reason_code`, `limitations[]`), `evidence_refs` (resolving to `evidence_id`s in the same scope), and `finding_identity` (`finding_id`, `status`, `basis`, `confidence`, `subject`), test `test_case`, envelope `repository`/`config`, and the run-log index `logSchemaVersion: 2` linkage fields (§46). Pre-existing keys keep their relative order and bytes; SARIF 2.1.0 is unchanged (provenance is JSON-only). P2.5 declares these keys as optional additive fields in `schemas/checktest-report.schema.json` and adds worked examples (`docs/reporting-contract.md` §4.16–§4.17).

Known limits in the P2.4 implementation:

- Suite capture is absent from both shipped adapters, so `finding_identity.subject.suite` is never emitted; a declaration without a captured suite is `medium` confidence, and same-name declarations in distinct suites are indistinguishable and stay `ambiguous` until suites are captured.
- `test_case` has no producer today (adapter parametrize support carries counts only) — a parameterized declaration without a reliable case identity is `medium` confidence.
- `body_hash` is reserved by the finding-identity contract but is not emitted.
- No stable framework-generated test identifier is captured: renames stay new/unmatched; moved files are never matched by basename or hash.
- The finding-identity file component is the report file path (cwd-relative); a different working directory yields a different `finding_id`. Repository/revision/rule-version/config comparability stays separate (P3.1).
- Finding-level `provenance`/`availability` are omitted when referenced records disagree (`deriveFindingProvenance` in `src/reporters/json.ts`; behavior-changing; never first-record-wins).
- `run_identity` remains undeclared in the schema (ADR-047; Binding Decision §3); the provenance sidecar `command` is secret-scrubbed (`scrubCommand` in `src/provenance.ts`).

**Source:** `src/reporters/json.ts` (`serializeFinding`, `serializeTestResult`, `serializeEvidence`, `toJson`, `buildFindingIdentityCandidate`, `buildConfigContext`, `evidenceIdFor`, `evidenceOrigin`, `deriveFindingProvenance`), `src/core/result.ts` (`FindingEvaluation`), `src/core/evaluation.ts` (`evaluationOf`), `src/runlog.ts` (`buildIndexLine`, `RunLogIndexFields`), `src/provenance.ts` (`scrubCommand`), `src/rules/ct-fresh-001.ts`, `src/rules/ct-int-003.ts`, `src/rules/ct-int-004.ts`, `src/rules/ct-int-005.ts`, `src/rules/ct-mut-001.ts`; governed by `docs/adr/ADR-051-provenance-contract.md` and `docs/adr/ADR-052-finding-identity.md`; pinned by `tests/reporters/provenance.test.ts`, `tests/reporters/json.test.ts`, `tests/runlog.test.ts`, `tests/cli-runlog.test.ts`.

---

## 50. Baseline commands (P3.2–P3.5): creation, validation, atomic storage, comparison gate, reporting

P3.2 implements the baseline artifact format v1 (`baselineFormatVersion: 1`), its
validator/schema, and the explicit CLI surface `checktest baseline
create|validate|compare|update` (`src/baseline/`, `schemas/baseline.schema.json`),
plus atomic storage. P3.3 adds the deterministic comparison engine
(`src/baseline/compare.ts`, nine categories) and P3.4 the eight-input
comparability gate (`src/baseline/comparability.ts`); `baseline compare` runs
the gate before any delta and emits the comparison result. P3.5 adds the
dedicated comparison reporter (`src/baseline/report.ts`). Known limits at this
stage:

- **Comparison reporting is a dedicated reporter.** `src/baseline/report.ts`
  renders the JSON payload (`kind: "baseline"`, `status`, `counts`, `entries`,
  `comparability`) and the human summary from the same `ComparisonResult`, so
  both agree on counts and entries. The human summary shows the comparison
  status, the comparability breakdown (8 inputs by state; non-compatible inputs
  with code, reason and details), all nine category counts in fixed order, and
  per-category entries with before → after outcome and reason. No wall-clock
  timestamp is embedded in the comparison result (`baseline.timestamp` is
  baseline metadata only), and output is deterministic for identical inputs.
  The human output is plain text only — no Markdown/HTML comparison export yet
  (roadmap §6.7 export belongs to the Phase 6 viewer).
- **`resolved` requires a file-scoped finding.** A baseline finding with no
  current match is `resolved` only when both runs are `COMPARABLE`, the file
  remains in scope, the rule and version still exist, and the subject is
  file-scoped (e.g. file-level rule findings). Per-declaration disappearances
  are classified `unmatched/ambiguous` (deleted/renamed tests are
  indistinguishable from fixes), and scope reduction (`removed files`) or
  unknown comparability yields `no longer applicable` / `unmatched/ambiguous` —
  never `resolved`.
- **Unknown comparability inputs yield `PARTIAL`, not `COMPARABLE`.** Absent
  `repository.id` on either side (`--repository-id` is caller-supplied),
  incomplete analysis, rule-set/version changes (including per-finding
  `rule_version` drift against an unchanged `rules[]` list), adapter/capability
  changes, and config-fingerprint changes each keep the run `PARTIAL`; findings
  are still categorized but `resolved` is withheld. Any `incompatible` input
  (repository-id mismatch, scope `test_type`/`construct` change, format/schema
  mismatch, malformed identity) yields `NOT_COMPARABLE` with no finding delta.
- **`update` requires an existing valid baseline.** A missing, malformed, or
  invalid baseline is rejected unchanged (exit 2); `update` never creates a
  baseline. `create` refuses an existing target (exit 2; existing file stays
  byte-identical) — there is no implicit overwrite.
- **`repository.id` is caller-supplied.** `--repository-id <id>` populates
  `repository.id` on `create`/`update` and supplies the current-side id for
  `compare`; the CLI never infers a repository id from git, the clock, or the
  filesystem (`repository` may be `{}` when absent). `validate` rejects
  `--repository-id`.
- **Post-hoc filtering is not used.** The comparability gate runs before
  matching; a `NOT_COMPARABLE` run returns only `not_comparable` entries for
  the incompatible inputs.
- **No implicit config discovery.** Baseline commands honor only an explicit
  `--config <path>` (matching the existing CLI surface); a
  `checktest.config.json` in the working directory is not auto-loaded.
- **`.gitignore` untouched; no run-log side effects.** Run logging
  auto-ignores `.checktest/`, so committing a baseline at the default path
  `.checktest/baseline.json` needs an explicit `.gitignore` negation or
  `--baseline <path>`. Baseline operations never edit `.gitignore` and never
  write `.checktest/runs/` or `.checktest/index.jsonl`.
- **Secrets / machine paths rejected, not scrubbed.** Baseline validation
  rejects secret-like content and machine-specific absolute paths (exit 2)
  rather than redacting; repository-relative POSIX paths are the only accepted
  path form.
- **Non-report wire.** A baseline is a separate local JSON file; the `check`
  report wire stays `schemaVersion: 0.6` and `check` never creates or updates
  a baseline.

**Source:** `src/baseline/cli.ts` (`runBaseline`, `BASELINE_USAGE`),
`src/baseline/storage.ts` (`writeBaselineAtomic`, `readAndValidateBaseline`,
`baselineExists`), `src/baseline/validate.ts` (`validateBaselineDocument`,
`validateBaselineText`, `assertValidBaseline*`), `src/baseline/project.ts`
(`baselineFromReport`, `serializeBaseline`, `normalizeRepoPath`,
`normalizeEvidenceId`), `src/baseline/compare.ts` (`compareBaselines`,
`COMPARISON_CATEGORIES`), `src/baseline/comparability.ts`
(`evaluateComparability`), `src/baseline/report.ts`
(`buildComparisonReportPayload`, `serializeComparisonReportJson`,
`renderComparisonReport`), `schemas/baseline.schema.json`; governed by
`docs/baseline-contract.md` and `docs/adr/ADR-053-baseline-contract.md`;
pinned by `tests/baseline/` (`validate.test.ts`, `storage.test.ts`,
`project.test.ts`, `cli.test.ts`, `compare.test.ts`,
`comparability.test.ts`, `report.test.ts`).

---

## 51. Python declaration state (skip/xfail) — ceilings, WP3

Python skip/xfail detection is static and subject to two stated ceilings (no generic "disabled-test detection works everywhere" claim):

- **Class-level `@unittest.skip` is NOT inherited to methods.** A skip decorator on the class does not mark its `test_*` methods skipped; only method-level decorators classify. `classifyPythonDeclarationState` in `src/adapters/python/support.ts` reads decorators attached to the function node (tree-sitter walk and python3-ast fallback) and never propagates class-level state.
- **Conditional forms are `conditional-uncertain` with `condition_evaluable: false`.** `@pytest.mark.skipif(cond)` / `@unittest.skipIf(cond)` preserve the condition source verbatim; no static condition evaluator exists, so the condition is never evaluated and never resolves to a verdict on its own.

Recognized forms (both substrates): `pytest.mark.skip`, `pytest.mark.skipif`, `pytest.mark.xfail`, `unittest.skip`, `unittest.skipIf`, `unittest.expectedFailure`. Anything else returns `undefined` (present-only, no guessing).

**Source:** `src/adapters/python/support.ts` (`classifyPythonDeclarationState`), `src/adapters/python/collector.ts` (`pythonDeclarationState`, `decoratorNodes`); `docs/supported-syntax.md` (Python declaration state subsection); `docs/rules/ct-int-006-contract.md` §3/§9.

---

## 52. Python adapter does not collect nondeterminism signals (WP3)

The TypeScript adapter collects nondeterminism signals (CT-DET-001: unseeded `Math.random` → warning; `Date.now`/`performance.now` etc per ADR-056; seeded/fake-timers → info) via `collectNondeterminismSignals` in `src/adapters/typescript/collector.ts`. The Python adapter does **not**: `random.random()` and similar calls are unrecognized, and `src/adapters/python/collector.ts` attaches no `nondeterminism_signal` field. A Python test that uses unseeded randomness or wall-clock reads is therefore not flagged by CT-DET-001. This is a stated limitation, not a silent pass.

**Source:** `src/adapters/typescript/collector.ts` (`collectNondeterminismSignals`), `src/adapters/python/collector.ts` (no `nondeterminism_signal` attachment); `docs/adr/ADR-056-nondeterminism-signal-set.md`.

---

## 53. Exception specificity scope parity (WP3)

`exception_specificity` is per-declaration only (contract `docs/rules/ct-exc-001-contract.md` §evidence-type). Both adapters attach it to per-declaration `assertion_count` records (TS: `toThrow`/`rejects.toThrow`; Python: `pytest.raises`/`assertRaises`). Neither adapter's file-level/subject aggregate record carries it: the file-scope hook returns INDETERMINATE via absentSignalVerdict. (An earlier "TS file-level carries it" claim could not be verified against `src/adapters/typescript/collector.ts` — the aggregate record there carries no `exception_specificity`, matching the Python subject record and the contract; `tests/rules/wp3-task8-regression.test.ts` pins the absence.)

**Source:** `src/adapters/typescript/collector.ts` (per-declaration attachment only), `src/adapters/python/collector.ts` (`buildSubjectEvidence` carries none), `tests/rules/wp3-task8-regression.test.ts` ("file-scope verdicts are per-declaration-only").
