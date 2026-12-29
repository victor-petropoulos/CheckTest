# Supported Syntax

This document describes the syntax and framework constructs that CheckTest recognizes, the assertion forms it classifies, the executability establishment rule, and the declared analysis scope.

---

## Framework Allowlist

**Jest**, **Vitest** and **Bun** are supported. The detector recognizes **runtime** imports from:

- `jest`
- The 12 `@jest/*` subpaths in `JEST_RUNTIME_SPECIFIERS` that ship runtime code:
  `@jest/console`, `@jest/core`, `@jest/expect`, `@jest/expect-utils`, `@jest/fake-timers`,
  `@jest/globals`, `@jest/reporters`, `@jest/schemas`, `@jest/source-map`,
  `@jest/test-result`, `@jest/test-sequencer`, `@jest/transform`
- `vitest` and `vitest/*`
- `bun:test` → framework `bun`, `derived: false`. Example: `import { describe, expect, test } from 'bun:test'` reports `framework: 'bun'`, `derived: false` (runtime-import detection via the `bun:test` branch of `detectFrameworkDetail()` in `src/adapters/typescript/support.ts`), never re-labeled as Jest or Vitest.

It also recognizes one non-import runtime signal: a member call `vi.<name>(...)` whose receiver is the bare identifier `vi`. Vitest's `globals: true` exposes `vi` on the global scope, so a globals-enabled file may use it with no import declaration; such a call marks the file Vitest. A property named `vi` on another object (`obj.vi.fn()`) or a longer identifier (`myvi.fn()`) does not count.

Type-only imports (`import type ...` or all-type named imports) are ignored — they prove nothing about the runtime framework.

A file with **no** runtime framework evidence and **no** bare-global declaration shape falls through to `UNKNOWN_FRAMEWORK` → `UNSUPPORTED`. However, a bare-global declaration shape **does** fire a derived fallback (see [Limitations §22](./limitations.md#22-mocha-class-bare-global-derivation)): bare `describe`/`it`/`test` with or without bare `expect()` — no imports, no local bindings — derives `mocha` (DERIVED signal). Files with bare declaration **+** bare `expect(...)` keep the existing jest derivation (same provenance path). Imported bindings suppress all derivations. Mixed-framework files (two distinct framework signals present) still report `MIXED_FRAMEWORK` (not first-wins). Vitest is supported: `it`/`test` declarations from a `vitest` import or `vi.*` evidence are collected like Jest. Bun: `import { describe, expect, test } from 'bun:test'` → framework `bun`, `derived: false`.

**Zero new mappings.** The §4 proposed signal list resolves to zero new mappings: no new specifier→framework mappings and no heuristics; the 7 unknown-framework files are 5 Playwright UI specs outside the §31 declared boundary and 2 helper-only files that assert nothing by design (see [Limitations §31](./limitations.md#31-framework-unknown-files-are-unsupported-as-expected)).

**Source:** `src/adapters/typescript/support.ts:22` (`SUPPORTED_FRAMEWORKS = ['jest', 'vitest', 'mocha', 'bun']`), `src/adapters/typescript/support.ts:105` (`JEST_RUNTIME_SPECIFIERS`), `src/adapters/typescript/support.ts:229` (`detectFramework`), `src/adapters/typescript/support.ts:289` (`isGlobalViMemberCall`), `src/adapters/typescript/support.ts:304` (`isTypeOnlyImport`), `src/adapters/typescript/collector.ts:184-187` (unsupported on non-supported framework), `case-15-mixed-framework` (fixture 15), `case-24-vitest-standard` (fixture 24), `case-28-global-vi` (fixture 28).

---

<!-- The rule metadata `docsUrl` (src/rules/ct-int-001.ts) hardcodes the
     historical `#assertion-forms-11-forms-a9` fragment; this explicit anchor
     keeps that external link resolving after the heading rename below. -->

<a id="assertion-forms-11-forms-a9"></a>

## Assertion Forms (49 forms, A9)

The following 49 assertion form IDs are recognized. The first 45 map to a Jest/Vitest matcher on an `expect(...)` chain — the original 30 (11 + 17 added by the matcher expansion, frozen form set 2026-11-22: 11 plain + 6 negated) plus 12 added by the open-item #1 matcher recognition, plus 3 negated called-with forms added 2026-12-28 (`expect-not-to-have-been-called-with`, `expect-not-to-have-been-nth-called-with`, `expect-not-to-have-been-last-called-with`). The final 4 are supertest/superagent HTTP fluent forms, recognized on a non-`expect`-rooted chain (see [Supertest HTTP Assertion Chains](#supertest-http-assertion-chains)), plus the chai `expect(x).to.equal(y)` family and the should.js `.should.equal(y)` family. **These 49 strings are the verbatim elements of `SUPPORTED_ASSERTION_FORMS` in `src/adapters/typescript/capabilities.ts`.**

| Form ID                                    | Matcher                                                                    | Syntax Example                                                      |
| ------------------------------------------ | -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `expect-to-be`                             | `toBe`                                                                     | `expect(1 + 1).toBe(2)`                                             |
| `expect-to-equal`                          | `toEqual`                                                                  | `expect({ a: 1 }).toEqual({ a: 1 })`                                |
| `expect-to-be-truthy`                      | `toBeTruthy`                                                               | `expect(value).toBeTruthy()`                                        |
| `expect-to-be-falsy`                       | `toBeFalsy`                                                                | `expect(value).toBeFalsy()`                                         |
| `expect-to-throw`                          | `toThrow`                                                                  | `expect(() => { throw new Error('x'); }).toThrow('x')`              |
| `expect-rejects-to-throw`                  | `rejects.toThrow`                                                          | `await expect(Promise.reject(new Error('x'))).rejects.toThrow('x')` |
| `expect-to-match-snapshot`                 | `toMatchSnapshot`                                                          | `expect(rendered).toMatchSnapshot()`                                |
| `expect-to-contain`                        | `toContain`                                                                | `expect(array).toContain(item)`                                     |
| `expect-matcher-utils`                     | `expect.any` / `objectContaining` / `arrayContaining` / `stringContaining` | `expect(x).toEqual(expect.objectContaining({ a: 1 }))`              |
| `expect-to-match-object`                   | `toMatchObject`                                                            | `expect(obj).toMatchObject({ a: 1 })`                               |
| `expect-to-have-been-called-times`         | `toHaveBeenCalledTimes`                                                    | `expect(mock).toHaveBeenCalledTimes(1)`                             |
| `expect-to-be-undefined`                   | `toBeUndefined`                                                            | `expect(x).toBeUndefined()`                                         |
| `expect-to-have-property`                  | `toHaveProperty`                                                           | `expect(obj).toHaveProperty('a')`                                   |
| `expect-to-be-defined`                     | `toBeDefined`                                                              | `expect(x).toBeDefined()`                                           |
| `expect-to-have-length`                    | `toHaveLength`                                                             | `expect(arr).toHaveLength(2)`                                       |
| `expect-to-be-greater-than`                | `toBeGreaterThan`                                                          | `expect(2).toBeGreaterThan(1)`                                      |
| `expect-to-be-null`                        | `toBeNull`                                                                 | `expect(x).toBeNull()`                                              |
| `expect-to-match`                          | `toMatch`                                                                  | `expect('abc').toMatch(/a/)`                                        |
| `expect-to-have-been-called`               | `toHaveBeenCalled`                                                         | `expect(fn).toHaveBeenCalled()`                                     |
| `expect-to-have-been-called-with`          | `toHaveBeenCalledWith`                                                     | `expect(fn).toHaveBeenCalledWith(1)`                                |
| `expect-to-match-inline-snapshot`          | `toMatchInlineSnapshot`                                                    | `expect('x').toMatchInlineSnapshot()`                               |
| `expect-to-be-greater-than-or-equal`       | `toBeGreaterThanOrEqual`                                                   | `expect(2).toBeGreaterThanOrEqual(2)`                               |
| `expect-not-to-be`                         | `not.toBe`                                                                 | `expect(1).not.toBe(2)`                                             |
| `expect-not-to-contain`                    | `not.toContain`                                                            | `expect([1]).not.toContain(2)`                                      |
| `expect-not-to-have-property`              | `not.toHaveProperty`                                                       | `expect(obj).not.toHaveProperty('b')`                               |
| `expect-not-to-be-null`                    | `not.toBeNull`                                                             | `expect(x).not.toBeNull()`                                          |
| `expect-not-to-throw`                      | `not.toThrow`                                                              | `expect(fn).not.toThrow()`                                          |
| `expect-not-to-have-been-called`           | `not.toHaveBeenCalled`                                                     | `expect(fn).not.toHaveBeenCalled()`                                 |
| `expect-not-to-have-been-called-with`      | `not.toHaveBeenCalledWith` / `not.toBeCalledWith`                          | `expect(fn).not.toHaveBeenCalledWith(1)`                            |
| `expect-not-to-have-been-nth-called-with`  | `not.toHaveBeenNthCalledWith`                                              | `expect(fn).not.toHaveBeenNthCalledWith(2, 1)`                      |
| `expect-not-to-have-been-last-called-with` | `not.toHaveBeenLastCalledWith`                                             | `expect(fn).not.toHaveBeenLastCalledWith(1)`                        |
| `supertest-expect-status`                  | `.expect(status)` on an HTTP chain                                         | `request(app).get('/').expect(201)`                                 |
| `supertest-expect-body`                    | `.expect(status, body, …)` on an HTTP chain                                | `request(app).get('/').expect(201, 'Created')`                      |
| `chai-to-equal`                            | chai `to.equal` / `to.eql` on an `expect(...)` chain (chai family)         | `expect(x).to.equal(y)`                                             |
| `should-to-equal`                          | should.js `.should.equal` / `.should.eql` on a `.should` member chain      | `x.should.equal(y)`                                                 |

**Source:** `src/adapters/typescript/capabilities.ts` (`SUPPORTED_ASSERTION_FORMS` — 49 entries: 45 Jest/Vitest matcher form IDs + the 2 supertest-expect-* forms + the 2 chai/should chain forms), `src/adapters/typescript/support.ts` (`ASSERTION_FORM_BY_MATCHER`), `src/adapters/typescript/support.ts` (`ASSERTION_NEGATED_FORM_BY_MATCHER` — the 15 sync `not.<matcher>` form IDs, 17 matcher keys, including the 4 called-with keys added 2026-12-28), `src/adapters/typescript/support.ts` (`SUPERTEST_HTTP_METHODS`), `src/adapters/typescript/support.ts` (`isSupertestChain`), `src/adapters/typescript/support.ts` (`classifyForm` supertest branch). The 2 supertest forms (`supertest-expect-status`, `supertest-expect-body`) are recognized on non-expect-rooted chains — see [Supertest HTTP Assertion Chains](#supertest-http-assertion-chains). The 2 chai/should forms (`chai-to-equal`, `should-to-equal`) are recognized on expect-rooted (`expect(x).to.equal(y)`) and `.should`-member (`x.should.equal(y)`) chains; unmapped chai/should chains stay null (unsupported-form gap).

### Recognized Shapes

1. **Synchronous**: `expect(<arg>).<matcher>(...)` where `<matcher>` is one of the positive sync matchers above.
2. **Synchronous negation**: `expect(<arg>).not.<matcher>(...)` — a literal `.not` whose receiver is a direct `expect(...)` call, for the 15 negated matchers listed in the table above (including the 3 called-with forms added 2026-12-28, where `not.toBeCalledWith` shares the same form ID as `not.toHaveBeenCalledWith`). A computed `.not` with a string-literal-resolvable name is classified (maps to the negated form); a NON-LITERAL computed `.not` (`expect(x).not[m]()`) and async negation (`expect(p).rejects.not.<matcher>()` / `resolves.not.`) are NOT classified (see below).
3. **Async rejects**: `await expect(<promise>).rejects.toThrow(<matcher>?)` — the only async form in the allowlist.

### Not Recognized (recorded as unsupported forms)

- `expect(x).toBeCloseTo(...)` and other matchers not among the supported form IDs — matcher not in the allowlist. (`toBeCalledWith`/`toBeCalled` are aliases of the supported `toHaveBeenCalledWith`/`toHaveBeenCalled` forms and ARE recognized.)
- `expect(x)[computedMatcher]()` and `expect(x).not[computedMatcher]()` where the name is not a string literal (NON-LITERAL computed) — matcher name (or the `.not` computed argument) is not statically resolvable.
- `expect(x).rejects.not.toBe(...)`, `expect(p).resolves.not.<matcher>()` — async negation is deferred to milestone-2; the `.not` receiver is not a direct `expect(...)` call.
- `expect.soft(...)`, `expect.extend(...)` custom matchers, node:assert (`assert.*`), and custom assertion helpers — outside the declared `test-body` scope.
- Node `assert.*` and unmapped chai/should chains (e.g. `expect(x).to.be.true`, `expect(x).to.have.nested.property(y)`) — the `assert` namespace is in `UNSUPPORTED_ASSERTION_NAMESPACES`; unmapped chai/should chains return null (unsupported-form gap).
- Supertest HTTP assertion chains `request(app).<method>(...).expect(...)` are classified separately (see [Supertest HTTP Assertion Chains](#supertest-http-assertion-chains)); a chain whose terminal call is neither a recognized supertest form nor a Jest matcher lands in the unsupported reporting path at `collector.ts:675` (expect-rooted) / `:682` (namespace check) — for chains rooted at `expect` or an `UNSUPPORTED_ASSERTION_NAMESPACES` member. Other fluent chains (non-expect, non-namespace terminals) remain null-recorded per the pre-existing heuristic gap (`support.ts:63-65`), not silently dropped from the recognized paths.

---

## Executability Establishment Rule (A7)

An assertion is **established** (counted toward `assertion_count`) **only** when it appears in the **straight-line body** of a test function — the exact definition is in [Straight-Line Body](#straight-line-body-e) below.

An assertion is **unestablished** (not counted, availability becomes `UNKNOWN`) when:

| Condition                                                                                                                       | Reason reported                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| After an unconditional `return` or `throw` in the same block                                                                    | `assertion appears after an unconditional return/throw; execution cannot be established statically`                 |
| Inside a nested block or control-flow construct (`if`/`else`, loop, `try`/`catch`/`finally`, `switch`, `do`, labeled statement) | `assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically` |
| Inside a nested callback (arrow function, function expression, or function declaration nested in the test body)                 | `assertion is inside a callback; callback execution cannot be established statically`                               |
| Inside a test declaration whose form is not fully supported (`each` over a non-literal table, `skip`, `only`, ...)              | `'it.each' is not a supported test declaration form; how often its body runs cannot be established statically`      |

**Recognition completeness** (whether the collector _recognized_ the construct) is separate from **executability**. A recognized but unestablished assertion leaves `analysis.completeness = COMPLETE` but `evidence.assertion_count.availability = UNKNOWN`. An **unrecognized declaration form** is a recognition gap and additionally leaves `completeness = INCOMPLETE`. The nested-block census size (misc 108, nested-only 67) and the never-FAIL invariant are documented in [Limitations §35](./limitations.md#35-nested-block-assertions-loop-establishment-shipped).

**Source:** `src/adapters/typescript/collector.ts:68-73` (the three reason constants), `src/adapters/typescript/collector.ts:492-540` (`scanTestBody`), `src/adapters/typescript/collector.ts:542-555` (`isControlFlow`), `src/adapters/typescript/collector.ts:570-600` (`describeAssertion`).

### Loop-candidate supply and execution-proof adjudication

Rule 3's loop-nested cases split by **outcome** since the reversal of [Limitations §35](./limitations.md#35-nested-block-assertions-loop-establishment-shipped): the D1 recognizers supply candidates (never `established`), and the central `execution_proof` layer adjudicates.

| Loop shape                                                                                                                                                                                                                                                                     | Unestablished reason                                                                                                                                                                             | With a valid `execution_proof`                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `for-of`/`for-in` over a **non-empty literal** collection, in-loop `expect` recognized (TS); `for` over literal list/tuple/dict, `while` with literal bounded count (Python)                                                                                                   | `assertion is inside a loop with a statically non-empty iterable; execution cannot be established without run proof (candidate supplied for execution-proof adjudication)` — D1 candidate supply | **established**: CT-INT-003 PASS (Q3 require-both: valid proof AND in-loop expect); the reason records the proof provenance     |
| TS identifier or member-expression iterable (`info`, `out.changedFunctions`) + preceding straight-line strict size assert (K3 forms: `toBeGreaterThan(0)`, `toBeGreaterThanOrEqual(1)`, `toHaveLength(n>0)`, `not.toHaveLength(0)`, `.length toEqual(n>0)`) + in-loop `expect` | loop-candidate reason with the static-size proof attached (DIRECT tier, `source_tier: 'direct-static-size'`; no coverage artifact)                                                               | **established**: CT-INT-003 PASS via the DIRECT `execution_proof`; an admissible EXTERNAL run proof still takes precedence (K6) |
| Python identifier loop + preceding `assert len(x) > 0` / `len(x) >= 1` / `len(x) == n` (`n>0`, local identifier only) + in-loop `assert`                                                                                                                                       | same DIRECT-tier candidate supply                                                                                                                                                                | **established**: CT-INT-003 PASS via the DIRECT `execution_proof` (K5 parity)                                                   |
| TS index-`for` `i < arr.length` bound; TS `for-in` over `Object.keys(map)`; Python `len(obj.items())` member form; conditional size assert; size assert inside the loop body; mutation/reassign/alias/shadow of the binding between assert and loop                            | `assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically` (candidate reverts via `revertLoopCandidate`)                                | stays unestablished → FAIL                                                                                                      |
| Empty or unknown iterable; conditional `break`/`return` in the body; unbounded `while` (e.g. `while (true)`)                                                                                                                                                                   | `assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically` (no static non-empty proof → not a candidate)                                | stays unestablished → FAIL                                                                                                      |
| `forEach` / any callback                                                                                                                                                                                                                                                       | `assertion is inside a callback; callback execution cannot be established statically` (`REASON_CALLBACK`, out of candidate scope)                                                                | stays unestablished → FAIL                                                                                                      |
| Python comprehension / generator expression                                                                                                                                                                                                                                    | `assertion is inside a nested block …` (trip count not observable through comprehension syntax — outside `PYTHON_LOOP_TYPES`)                                                                    | stays unestablished                                                                                                             |

Proof channels: TypeScript — `--coverage-report` + `--coverage-map <file>=<file>` + `--per-test-run` + `--per-declaration-coverage` + `--source-revision <HEAD>` (Tier-1 KNOWN only under attestation + self-coverage + single declaration + revision match); Python — scoped path `--coverage-report` + `--coverage-map <file>=<file>` + `--per-test-run` (the artifact's own `source_revision` carries the revision; `--per-declaration-coverage` does not apply to the Python adapter). A stale/mismatched-revision proof is not admissible → INDETERMINATE (UNKNOWN ⇒ no value, ADR-048 §4). One-cycle kill-switch, default ON: `{"rules": {"CT-INT-003": {"execution_proof": false}}}` via `--config`. Pinned by `tests/cli-plan-d-proof.test.ts` (9 cases).

**Static-size path:** the identifier-iterable rows above carry a **DIRECT** `execution_proof` record — no coverage artifact required; precedence is admissible EXTERNAL run proof > DIRECT static > stale/absent run proof (a stale EXTERNAL is treated as absent, K6); the kill-switch disables both tiers. Unsupported static forms (pinned FAIL in `tests/cli-plan-d1-identifiers.test.ts`, 22 cases): TS index-for `i < arr.length` bound (G2), `for-in` via `Object.keys`, Python `len(obj.items())` member form (G3), conditional or in-loop size asserts, and any mutation/alias/shadow/reassign between assert and loop. **CT-INT-001 is unchanged on TS identifier loops (G1)**: the DIRECT proof feeds CT-INT-003 only — the INT-001 established count still excludes the in-loop assertion, so INT-001 stays INDETERMINATE there.

**Source:** `src/adapters/typescript/collector.ts` (`REASON_LOOP_CANDIDATE`, loop-candidate branch in `scanTestBody`), `src/adapters/python/collector.ts` (`PYTHON_LOOP_TYPES`, `pythonLoopProof`, `testEvidence` UA emission), `src/providers/coverage.ts` (`executionProofRecord`, Tier-1 gate in `applyCoverageReport`), `src/rules/ct-int-003.ts` (`local_decision` proof consumption, `LOOP_CANDIDATE_MARKER`), `docs/adr/ADR-048-execution-proof-kind.md`.

### Clearing a loop FAIL (execution-proof remedies)

A loop FAIL (CT-INT-003 FAIL or INDETERMINATE on a loop-nested assertion) reports **establishment not proven** — never "the test is wrong". The reason vocabulary is candidate-supply language, not defect language: the D1 loop-candidate reason ends with the `LOOP_CANDIDATE_MARKER` value `'candidate supplied for execution-proof adjudication'` (`src/rules/ct-int-003.ts`), and shapes that are not candidates (or whose candidate reverted) carry `REASON_NESTED_BLOCK`, the value `'assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically'` (`src/adapters/typescript/collector.ts`; the Python mirror export is `REASON_NESTED_BLOCK` in `src/adapters/python/support.ts`). The complete set of remedies for a loop FAIL is the two proof paths below; the [Mock interception unverified](#mock-interception-unverified) remedy (DI seam / interception self-test) belongs to the _mock_ signal, not the loop FAIL, and is not repeated here.

**Path 1 — preceding strict size assertion (DIRECT tier, no coverage artifact).** In the same declaration, immediately before the loop, write a straight-line strict size assertion on the loop's iterable binding, with the in-loop expect still recognized. TS (the K3 strict forms from the [loop-candidate table](#executability-establishment-rule-a7) above): `toBeGreaterThan(0)`, `toBeGreaterThanOrEqual(1)`, `toHaveLength(n>0)`, `not.toHaveLength(0)`, `.length toEqual(n>0)` (literal `n>0`). Python (K5 parity): `assert len(x) > 0`, `len(x) >= 1`, or `len(x) == n` with literal `n>0`, local identifier only. The collector then attaches a DIRECT `execution_proof` record — `provenance: DIRECT`, `source_tier: 'direct-static-size'` — in `testScopeResult` (`src/adapters/typescript/collector.ts`; the require-both marker comment and the `source_tier` assignment), and CT-INT-003 PASSes via the DIRECT tier (ADR-048, DIRECT tier). Unsupported or disqualified static forms (TS index-`for` `i < arr.length` bound, `for-in` via `Object.keys`, Python `len(obj.items())` member form, conditional or in-loop size asserts, and any mutation/reassign/alias/shadow between assert and loop) stay FAIL — the unsupported-forms list in the [static-size path paragraph](#executability-establishment-rule-a7) above is authoritative; pinned FAIL in `tests/cli-plan-d1-identifiers.test.ts`.

**Path 2 — external per-test-run coverage (EXTERNAL Tier-1).** Run the test file under the adapter's per-test-run coverage pipeline and feed the report back (`--coverage-report` + `--coverage-map <file>=<file>` + `--per-test-run`, plus `--per-declaration-coverage` + `--source-revision <HEAD>` for TypeScript; Python's artifact carries its own `source_revision`). Admission is Tier-1: attestation + self-coverage + single declaration + revision match — the [proof-channels paragraph](#executability-establishment-rule-a7) above is the source. An admissible EXTERNAL run proof establishes the assertion (`execution_proof` → CT-INT-003 PASS) and takes precedence over the DIRECT static proof (K6, `preferredExecutionProof` in `src/providers/coverage.ts`). A stale or mismatched-revision proof is not admissible → INDETERMINATE (availability `UNKNOWN` carries no value, ADR-048 §4).

**Guidance.** Agent-driven use of CheckTest (reading the report, choosing the next command) follows the Agent workflow guidance, which defers the command inventory to the `using-checktest` skill and its command reference; the decision record for both proof tiers is ADR-048, and the boundary framing in [Limitations §48](./limitations.md#48-loop-and-nested-block-establishment-is-a-static-analysis-boundary).

**Source:** `src/rules/ct-int-003.ts` (`LOOP_CANDIDATE_MARKER`, `isAdmissibleProof`, `local_decision`), `src/adapters/typescript/collector.ts` (`REASON_NESTED_BLOCK`, `testScopeResult` DIRECT-tier `execution_proof` block, `source_tier: 'direct-static-size'`), `src/adapters/python/support.ts` (`REASON_NESTED_BLOCK` mirror export), `src/providers/coverage.ts` (`preferredExecutionProof`), [Limitations §48](./limitations.md#48-loop-and-nested-block-establishment-is-a-static-analysis-boundary), ADR-048.

### Examples

**Established (counts):**

```ts
it('adds', () => {
  expect(1 + 1).toBe(2); // straight-line body
});
```

**Unestablished — after return (does not count):**

```ts
it('returns before', () => {
  return;
  expect(1 + 1).toBe(2); // after unconditional return
});
```

**Unestablished — in callback (does not count):**

```ts
it('asserts in callback', (done) => {
  setTimeout(() => {
    expect(1 + 1).toBe(2); // inside nested callback
    done();
  }, 1);
});
```

**Unestablished — inside a nested block (does not count):**

```ts
it('asserts in a loop', () => {
  for (const value of []) {
    expect(value).toBe(1); // inside a loop — may never run
  }
});
```

---

## Straight-Line Body (E)

This is the definition of _straight-line_ used by the flow analysis in `scanTestBody`. It is a **syntactic shape test, not a dataflow analysis** — no branch conditions, loop trip counts or exception paths are evaluated.

An assertion is straight-line when **all six** rules hold:

| #   | Rule                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | It is a top-level statement of the test body (or the entire body of a concise arrow, `() => expect(x).toBe(1)`).                                                                                                                                                            |
| 2   | No top-level `return` or `throw` precedes it in that block. The first such statement ends the straight-line region; everything after it is unreachable.                                                                                                                     |
| 3   | It is **not** nested inside a block or control-flow construct — `if`/`else`, `for`/`for-in`/`for-of`, `while`, `do`, `try`/`catch`/`finally`, `switch`, or a labeled statement. These may or may not run.                                                                   |
| 4   | It is not inside a function nested in the body (arrow function, function expression, or function declaration). That is a callback.                                                                                                                                          |
| 5   | Its enclosing declaration is a bare `it(name, fn)` / `test(name, fn)` — a modifier form (`each`, `skip`, `only`, …) changes how often the body runs in ways milestone-1 does not model.                                                                                     |
| 6   | Declaration boundary: a finding belongs to **at most one** declaration. An `it` nested inside a test body has its own site and its own record, so scanning it for the outer declaration would count its assertions for the wrong test (the Rule 6 guard in `scanTestBody`). |

Failing a rule does **not** make the assertion unrecognized. It is still classified and reported; it only loses `established`, so it is excluded from the count and the availability becomes `UNKNOWN`. Presence alone never proves execution.

**Loop outcome:** failing rule 3 for a loop is the _shape_ outcome; the _establishment_ outcome splits. A loop with a static non-empty proof and a recognized in-loop `expect` (TS: `for-of`/`for-in` over literal collection, index-`for` over literal bound, literal-bounded `while`; Python: `for` over literal, literal-bounded `while`) carries the D1 loop-candidate reason — the recognizers never set `established` themselves; a valid central `execution_proof` (per-declaration coverage, Tier-1 preconditions, revision match) adjudicates it to established (CT-INT-003 PASS). Empty or unknown iterable, conditional `break`/`return`, unbounded `while`, `forEach`/any callback, and Python comprehensions stay unestablished (proof + non-candidate reason → FAIL; stale proof → INDETERMINATE). The Plan D.1 static-size path adds identifier iterables: an identifier/member-expression loop + preceding straight-line strict size assert + in-loop expect is established via the DIRECT `execution_proof` tier (no coverage artifact); unsupported: index-for `i < arr.length` bound, `for-in` via `Object.keys`, Python `len(obj.items())` member form, conditional/in-loop size asserts, and mutation/alias/shadow between assert and loop (CT-INT-001 unchanged on TS identifier loops, G1). Outcome table: the loop-candidate subsection of [A7](#executability-establishment-rule-a7) above; how to clear a loop FAIL — the two execution-proof remedy paths and the non-claim framing — in [Clearing a loop FAIL (execution-proof remedies)](#clearing-a-loop-fail-execution-proof-remedies) above.

The outermost reason wins when several apply — an assertion after a `return` that also sits in a callback reports the `return`.

**Source:** `src/adapters/typescript/collector.ts` (`scanTestBody` — the six rules, written in full above the function; the Rule 6 declaration-boundary guard), `src/adapters/typescript/collector.ts` (`isControlFlow` — the construct list behind rule 3).

---

## Test Declarations (F)

Every `it` / `test` call site in the file is located and reported. A declaration is **never silently omitted**: the evidence record always carries `N test declaration(s) recognized, M not fully supported: …` whenever `M > 0`.

**Fully supported — the only form that can establish assertions:**

| Form                                                 | Example                                                                                                                                                                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bare declaration with an inline body                 | `it('name', () => { … })`, `test('name', function () { … })`                                                                                                                                               |
| `each` over a **statically countable literal table** | `it.each([[1, 2], [3, 4]])('adds', (a, b) => { ... })`, `it.each(([1, -2]))('n %i', (n) => { ... })`, `test.each([1, 2])('n %i', (n) => { ... })`, `test.each([1, 2, 3] as const)('n %i', (n) => { ... })` |

**Detected, but not fully supported (declared unsupported):**

| Form                            | Example                                                                            | Why not supported                                                                                                                                                |
| ------------------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `each` over a non-literal table | `test.each(makeRows())('adds', (a, b) => { ... })`, `it.each(envRows)('n %i', fn)` | the table is a call, template or computed member, or an identifier whose in-file initializer is not a literal array — the row count is not statically enumerable |
| `each` (tagged template)        | ``test.each`row ${n}`('adds', (n) => { ... })``                                    | rows come from template interpolations, so the count is not statically enumerable either                                                                         |
| `skip`                          | `it.skip('name', () => { … })`                                                     | the body does not execute at all                                                                                                                                 |
| `only`                          | `it.only('name', () => { … })`                                                     | changes the executed test set; milestone-1 reports conservatively rather than modelling the filter                                                               |
| `todo`                          | `it.todo('name')`                                                                  | declaration only — no executable body, contributes no assertions                                                                                                 |
| `failing`                       | `it.failing('name', () => { … })`                                                  | the body is expected to throw; its assertions do not run                                                                                                         |
| `concurrent`                    | `it.concurrent('name', () => { … })`                                               | concurrent execution order is not modelled                                                                                                                       |
| Chained modifiers               | `test.concurrent.only('name', () => { … })`, `it.skip.each(t)('name', fn)`         | the whole chain is recognized and reported as one declaration, modifier recorded as `concurrent.only` / `skip.each`                                              |
| `skipIf` / `runIf`              | `it.skipIf(cond)('name', () => { … })`                                             | the condition is a runtime value                                                                                                                                 |
| Any other modifier              | `it.whatever('name', () => { … })`                                                 | unrecognized modifier on a recognized root — reported, never dropped                                                                                             |
| Non-inline body                 | `it('name', helperFn)`                                                             | the body is an identifier the collector cannot resolve or scan                                                                                                   |

### `it.each` / `test.each` over a literal table — counted as xN

An `each` table is **statically countable** when the table argument is an `ArrayExpression` whose elements are, recursively, primitive literals (string / number / boolean / null), negative numeric literals, parenthesized forms of those, a spread of a literal array, or nested arrays of them — no calls, template literals or computed members (`literalTableRows`, `isLiteralTableCell`, `src/adapters/typescript/support.ts`). An identifier table also counts when it resolves to a **same-file, order-guarded `const` whose initializer is a literal array** (`findEnclosingInitializer`, `src/adapters/typescript/support.ts`) — e.g. `const rows = [[1, 2]]; it.each(rows)(...)`. A TypeScript `as const` assertion is a **transparent wrapper**: `unwrapParens` in `src/adapters/typescript/support.ts` peels the `AsExpression` to its underlying expression before the array check, so `it.each([1, 2, 3] as const)(...)` and `it.each(rows as const)(...)` are countable exactly as their unwrapped forms. Only the underlying expression must be a countable literal array (or a resolvable in-file `const`); a non-literal expression under `as const` (e.g. `it.each(makeRows() as const)(...)`) unwraps to a call and keeps the `unsupported-form` gap. For such a declaration the gap closes: the ONE shared callback runs once per row, so the declaration's established count is multiplied by the row count (`rows x straight-line assertion count`) and the record reports `availability: KNOWN` with `coverage.status: COMPLETE`. One `TestScopeResult` per declaration site is kept — the value is an aggregate `xN`, not one record per row, so the test id shape (`<file>#<declaration>@<line>:<index>`) is unchanged.

Two limits keep the model honest:

- An **empty** literal table is not counted (jest rejects it and it runs nothing), and an identifier whose initializer is not a literal array (a call, template, env-derived value, or a declaration after the use site) keeps the `unsupported-form` gap rather than being counted off a form the model did not verify. The same holds for `as const`: `makeRows() as const` unwraps to the call `makeRows()` and stays a gap — `as const` does not make a non-literal table countable.
- A non-straight-line callback (nested block, callback, statement after `return`) still loses `established` per assertion exactly as a bare `it` does, so a partial body reports a partial count with `availability: UNKNOWN` — never a fabricated `rows x 0`.

Everything else — `it.runIf`, `it.skipIf`, `it.only`, `it.concurrent`, `it.failing`, chained modifiers, the tagged-template form, and any table that does not resolve to a literal array — is **unchanged**: recognized, reported, `unsupported-form` gap → `availability: UNKNOWN` → the rule's `unknown_evidence_policy` (INDETERMINATE by default).

**Detection is by root, not by an enumerated modifier list.** Any call whose callee peels down to the identifier `it` or `test` — through `.modifier`, `f(...)` chaining or a tagged template — is a declaration. That is why an _unrecognized_ modifier (`it.whatever`) is still reported instead of vanishing.

Calls rooted at anything else (`describe`, `beforeEach`, a local helper) are **not test declarations** and are correctly out of scope.

### Status and completeness consequences

**Scope of this table: the FILE-LEVEL aggregate record** (`AnalysisOutput.evidence`), not a per-declaration record. A per-declaration record is scoped to one site and is tabulated separately under [Five Declaration Gaps](#five-declaration-gaps-each-gets-its-own-record) — the two scopes do not necessarily agree, and reading one as the other is the source of the `it.todo` contradiction.

| Situation (file-level aggregate)                                              | `coverage.status` | `analysis.completeness` | `availability` |
| ----------------------------------------------------------------------------- | ----------------- | ----------------------- | -------------- |
| All declarations bare, all assertions established                             | `COMPLETE`        | `COMPLETE`              | `KNOWN`        |
| Declaration-only form (`it.todo`) — body provably absent, so nothing was lost | `COMPLETE`        | `COMPLETE`              | `KNOWN`        |
| Modifier form **with** a body, or a non-inline body                           | `PARTIAL`         | `INCOMPLETE`            | `UNKNOWN`      |

The rows are single-cause shorthands: a declaration-only form is not a capability gap (`support.ts:779` `isCapabilityGap`), so a file whose ONLY gaps are declaration-only aggregates as `COMPLETE`/`KNOWN` above — but one declaration-only form mixed with any capability gap makes the aggregate `PARTIAL`/`UNKNOWN` (the fold-in is at `collector.ts:323-329`).

**Source:** `src/adapters/typescript/support.ts:530` (`TEST_DECLARATION_NAMES`), `:682-691` (`classifyTestDeclaration`), `literalTableRows` / `isLiteralTableCell` / `literalArrayLength` / `spreadLiteralRows` / `findEnclosingInitializer` / `unwrapParens` (`src/adapters/typescript/support.ts`), `:841-851` (`eachTableArgument`), `:853-893` (`declarationSite` — gap + `rowCount`), `:779` (`isCapabilityGap`), `:793-807` (`declarationGapReason`), `src/adapters/typescript/collector.ts:556-569` (`findTestDeclarations`), `:301-389` (`supported` — status/completeness fold-in).

---

## Declared Scope: `test-body` Only (A1)

The product analyzes **only the body of `it` / `test` calls** in the single file passed to `--test`.

- Cross-file helper resolution: **out of scope**. A call like `expectValidUser(id)` is recorded as an unsupported form with reason `custom assertion helper is out of the declared test-body scope` — never silently dropped. The same holds for a test body passed as an identifier (`it('x', helper)`).
- Runtime execution: **out of scope**. The test file is never executed (`runtime_execution` capability is `UNAVAILABLE`).
- Table-driven tests (`test.each` / `it.each`): a **statically countable** table (literal array, or an identifier bound to an in-file literal-array `const`) with an inline body is counted `rows x assertions`; any other table and the tagged-template form are **detected and reported** as declarations without analyzing their bodies. `.skip` / `.only` bodies are never analyzed — see [Test Declarations](#test-declarations-f).

**Source:** `src/adapters/typescript/support.ts:16` (`ANALYSIS_SCOPE = 'test-body'`), `src/adapters/typescript/collector.ts:227` (`custom_helper_resolution: UNAVAILABLE`), `src/adapters/typescript/support.ts:67` (`CUSTOM_HELPER_NAME_PATTERNS`), `src/adapters/typescript/support.ts:853-893` (`declarationSite` — the non-inline body gap).

## Python

Supported frameworks: **pytest** and **unittest**. Both are statically collected — the test file is never executed (`runtime_execution: UNAVAILABLE`, `custom_helper_resolution: UNAVAILABLE` at `src/adapters/python/collector.ts:430-432`).

**Source:** `src/adapters/python/capabilities.ts:18` (`SUPPORTED_FRAMEWORKS = ['pytest', 'unittest']`), `src/adapters/python/collector.ts:430-432` (both capabilities `UNAVAILABLE`).

### Framework attribution (7.11)

Per-test framework labels come from declaration shape, not raw text:

- `class Test*` methods → `unittest` (class-membership rule).
- Module-level `def test_*` → `unittest` only if the body contains an actual `self.assert*(...)` **call node** (tree-sitter call walk; `ast.Call` attribute walk in the stdlib-ast fallback). String literals, docstrings and snippet text are never inspected, so a `pytester.makepyfile("…self.assertEqual…")` snippet stays `pytest`.
- Subject-level `test.framework` uses pytest-first precedence: any pytest-labeled test → `pytest`; else any unittest-labeled test → `unittest`; a file with no collected tests keeps the default attribution (`src/adapters/python/collector.ts:1004-1006`). A pytest file that merely contains a `class Test*` helper is attributed `pytest`.

The JSON report emits the subject-level `framework` (`src/reporters/json.ts:312`) and, inside each `testResults[]` entry, a per-test `test.framework` copied from the analysis envelope (`src/reporters/json.ts:200-203`). The per-test key is present-only: it is omitted when the test carries no framework attribution, so TS tests — whose adapter produces no per-test framework — have no `test.framework` key.

### Test declaration forms

| Form                                | Example                                                                         | Recognized |
| ----------------------------------- | ------------------------------------------------------------------------------- | ---------- |
| Bare `test_*` function              | `def test_add(): assert 1 + 1 == 2`                                             | yes        |
| `class Test*` with `test_*` methods | `class TestMath(unittest.TestCase): def test_add(self): self.assertEqual(1, 1)` | yes        |

Every collected declaration gets identity `<file>#<name>@<line>` with `declaration: 'def'` (`src/adapters/python/collector.ts:668-674`). Cross-file helper bodies are never resolved (`custom_helper_resolution: UNAVAILABLE`, `:430-432`).

**Source:** `src/adapters/python/collector.ts:315-319` (`isTestFunction` — a `function_definition` whose `name` starts with `test_`), `:372-380` (`class_definition` whose `name` starts with `Test`, members scanned for `test_*` methods), `:668-674` (declaration identity).

### Python declaration state (WP3, CT-INT-006)

The Python adapter recognizes state-modifier decorators and records a present-only `declaration_state` on the per-declaration `assertion_count` record, classified by `classifyPythonDeclarationState` in `src/adapters/python/support.ts` (both substrates):

| Decorator form              | Classification          | `condition_evaluable` |
| --------------------------- | ----------------------- | --------------------- |
| `@pytest.mark.skip`         | `unconditional-skip`    | false                 |
| `@unittest.skip`            | `unconditional-skip`    | false                 |
| `@pytest.mark.xfail`        | `xfail`                 | false                 |
| `@unittest.expectedFailure` | `xfail`                 | false                 |
| `@pytest.mark.skipif(cond)` | `conditional-uncertain` | false                 |
| `@unittest.skipIf(cond)`    | `conditional-uncertain` | false                 |

Ceilings (stated honestly, no generic "disabled-test detection works everywhere" claim):

- **Class-level `@unittest.skip` is NOT inherited to methods** — a skip on the class does not mark its methods skipped; only method-level decorators classify.
- **Conditional forms are `conditional-uncertain` with `condition_evaluable: false`** — no static condition evaluator exists, so the condition source is preserved verbatim and never evaluated.
- Recognition is exact dotted form only (`pytest.mark.skipif`, `unittest.skipIf`, …); anything else returns `undefined` (present-only, no guessing). Both tree-sitter walk and the python3-ast fallback carry the same set.

### Assertion forms

| Form ID                  | Syntax example                         |
| ------------------------ | -------------------------------------- |
| `assert`                 | `assert 1 + 1 == 2`                    |
| `pytest.raises`          | `with pytest.raises(ValueError): fn()` |
| `self.assertEqual`       | `self.assertEqual(1 + 1, 2)`           |
| `self.assertTrue`        | `self.assertTrue(True)`                |
| `self.assertFalse`       | `self.assertFalse(flag)`               |
| `self.assertIsNone`      | `self.assertIsNone(value)`             |
| `self.assertRaises`      | `self.assertRaises(ValueError, fn)`    |
| `self.assertIn`          | `self.assertIn(item, container)`       |
| `self.assertAlmostEqual` | `self.assertAlmostEqual(a, b)`         |

These are the verbatim elements of `SUPPORTED_ASSERTION_FORMS` in `src/adapters/python/capabilities.ts:24-34`. Detection: plain `assert` → `assert_statement` node (`assert_statement` branch in `src/adapters/python/collector.ts`); `self.assert*` forms arrive with the `self.` prefix stripped into `ASSERTION_METHODS` (`src/adapters/python/support.ts`, matched in `collector.ts`); `pytest.raises` matches `attr.text === 'raises'` (`collector.ts`; stdlib-ast fallback in the embedded AST script).

### Parametrization, helper detection & unresolved calls

**Syntax recognition vs. semantic support.** Recognizing `@pytest.mark.parametrize(...)` or a same-file helper-name call is **syntax recognition** (a static AST pattern). Computing `parametrize_case_count` / `parametrize_cases` on the declaration's `assertion_count` record is an **additive count signal** — still static, never executed. The file is never executed (`runtime_execution: UNAVAILABLE`, `custom_helper_resolution: UNAVAILABLE`, `src/adapters/python/collector.ts`), so expansion stays one `TestScopeResult` per declaration (`<file>#<name>@<line>`, `declaration: 'def'`); no per-case records are fabricated and no runtime case is run (Option B).

**Literal lists expand additively.** A literal `@pytest.mark.parametrize("x", [1, 2])` yields one declaration whose `assertion_count` record carries `parametrize_case_count: 2` and `parametrize_cases: [{index: 0}, {index: 1}]`, with no `unclassified_constructs` entry and unchanged declaration identity — `tests/adapters/python/parametrize-expansion.test.ts` ("Literal 2-case parametrize (EXPANDABLE)", fixture `tests/adapters/python/fixtures/pytest_sample_parametrize.py`). List-of-strings argnames (`["a","b"]`) also expand — `tests/adapters/python/parametrize-classification.test.ts` ("C5 §1.2(c) argnames list-of-strings is EXPANDABLE"). Stacked all-literal decorators multiply (cartesian product): two stacked literal decorators with 2 and 3 values → `parametrize_case_count: 6` — `tests/adapters/python/parametrize-expansion.test.ts` ("Stacked all-literal (2×3)"). Conformance anchors: `CF-PARAM-001` / `CF-PARAM-002` python branches (`docs/conformance/justified-differences.md`).

**Non-literal / mixed / indirect stay unexpanded.** A comprehension, a variable element, a mixed `[1, unknown_var, 3]` list, or `indirect=True` yields NO `parametrize_case_count` / `parametrize_cases` and a verbatim `unclassified_constructs.reasons` entry:

| Construct                        | Verbatim reason in `unclassified_constructs.reasons` |
| -------------------------------- | ---------------------------------------------------- |
| comprehension / variable element | `non-literal parametrize values`                     |
| mixed literal / non-literal list | `mixed literal/non-literal parametrize values`       |
| `indirect=True`                  | `indirect=True parametrize`                          |

Proven by `tests/adapters/python/parametrize-expansion.test.ts` ("Non-literal values (Name/comprehension)", "MIXED [1, some_name, 3]", "indirect=True literal") and `tests/adapters/python/parametrize-classification.test.ts` (all `C5 §2` branch rows); fixtures `tests/adapters/python/fixtures/pytest_non_literal_param.py`, `pytest_indirect.py`, `pytest_mixed.py` exist on disk. `indirect=False` is treated as not-indirect and still expands — `tests/adapters/python/parametrize-classification.test.ts` ("C5 §2 indirect=False does not trigger INDIRECT").

**Custom assertion helper calls (+1, `SYNTAX_OBSERVED`).** A same-file custom assertion helper call in a test body (e.g. `assert_valid(True)` in `tests/adapters/python/fixtures/pytest_helper.py`) is counted `+1` for the call, plus each direct assert in the same-file helper's body counts `+1` (`SYNTAX_OBSERVED` only, never `EXECUTION_ESTABLISHED`) — `pytest_helper.py` yields `value: 2` for a test whose only call is `assert_valid(True)` and whose helper body has one assert — `availability: KNOWN`, strength `SYNTAX_OBSERVED` (Evidence Strength, D10), classified with verbatim reason `'custom assertion helper call'` — `tests/adapters/python/helper-detection.test.ts` ("GAP-PY-1 custom assertion-helper detection"). Name mentions in string literals / docstrings are NOT calls and stay uncounted — `tests/adapters/python/helper-detection.test.ts` ("GAP-PY-1 false-positive guard", fixture `pytest_fp_guard.py`). Cross-file helper resolution is **not supported** (`custom_helper_resolution: UNAVAILABLE`, `src/adapters/python/collector.ts`); a helper defined elsewhere (`check_result(1)` in `pytest_unresolved_call.py`, no conftest) is never resolved — see unresolved calls below.

**Unresolved simple-name calls, no fabricated assertions.** An unresolved simple-name call (`check_result(1)`) yields `assertion_count.value: 0`, no `parametrize_*` keys, and a present signal (`unestablished_assertions` / `unclassified_constructs`) with count 1 and reason `'unresolved call'` — never fabricated assertion evidence — `tests/adapters/python/helper-detection.test.ts` ("GAP-PY-5 unresolved-call mismatch", fixture `pytest_unresolved_call.py`). Builtins, defined names, and local bindings (assignment, `for`, `with-as`, `except-as`, nested def, local import, walrus) are excluded from the unresolved-call signal — `tests/adapters/python/helper-detection.test.ts` ("GAP-PY-5 local-name denylist guard", fixture `pytest_local_denylist.py`).

### Mock interception unverified

**Additive present-only gap-vocabulary signal (ADR-050).** The collectors record, per declaration and per subject, mock-dependent recognized assertions — TypeScript: `jest.fn()` / `jest.spyOn()` / mock bindings or mock-interaction matchers; Python: `mock` / `monkeypatch` bindings — whose interception effectiveness static analysis cannot verify. The signal is the additive side-field `mock_interception_unverified?: { count, reasons }` on the evidence record (`src/core/evidence.ts`), emitted **only when count > 0** — never serialized as `{count: 0, reasons: []}`; `availability: KNOWN`, `provenance: DIRECT`, strength `SYNTAX_OBSERVED` (the assertion form is visible in source; execution effectiveness is not observed). The per-language `reasons` are diagnostic context only — they never change `established` and never prove interception happened.

**Verdict semantics (CT-INT-005, severity `warning`).** Count 0 / absent → PASS — nothing unverified. Count > 0 → FAIL carrying the non-claim + remedy: "This flag does not prove the patch fails — introduce a DI seam or add an interception self-test" (Splash 6ad1525 pattern; the flag reports UNVERIFIED interception — it never proves interception happened, and never proves the patch fails). Known noise (e.g. DI-injected mocks) is absorbed by the `warning` severity posture (non-blocking annotation — `docs/ci-contract.md`) and the flag's non-claim text.

**Kill-switch, default ON.** Per-rule config override, mirroring the `execution_proof` style: `{"rules": {"CT-INT-005": {"mock_dependency_flag": false}}}` via `--config` disables the rule — the signal is ignored (count 0 → PASS). Default key `mock_dependency_flag: true` (`CT_INT_005.mock_dependency_flag`, `src/rules/ct-int-005.ts`); the kill-switch `activeMockSignal` mirrors `activeExecutionProof` (`src/rules/ct-int-003.ts`).

**Source:** `src/core/evidence.ts` (`mock_interception_unverified` side-field; the `EVIDENCE_TYPES` `mock_interception_unverified` record member), `src/rules/ct-int-005.ts` (`CT_INT_005.local_decision`, `activeMockSignal`, `MOCK_REASON`), `src/adapters/typescript/collector.ts` (per-declaration and subject-level present-only emission), `src/adapters/python/collector.ts` (`testEvidence` + subject-level present-only emission), [Limitations §47](./limitations.md#47-mock-interception-unverification-static-analysis-boundary), `docs/adr/ADR-050-ct-int-005-mock-interception-unverified.md`.

### Coverage formats

Auto-detected for Python: **coverage.py JSON** (`--cov-report=json`, parsed for `files.<name>.executed_lines`) and **lcov** (`--cov-report=lcov`, parsed via `SF:`/`DA:` records). For TypeScript/Jest/Vitest, supported coverage inputs are **Istanbul JSON** (`covered`), **c8 JSON** (`files.<path>.coveredLines`), raw Vitest `coverage-final.json` (flat Istanbul map, shape A — parsed natively; see [Limitations §25](./limitations.md)), and the **per-test-run derived shape**. See [Limitations §25](./limitations.md).

File identity matching differs by adapter. **Python:** the report must contain an entry for the analyzed test file itself, matched by **basename** (`collector.ts:444`); a report lacking it raises `no entry for <name> in ... report` (`:453`, `:464`). **TypeScript:** the provider matches the exact normalized path first (`coverage.ts:348-353`, `:545-547`); on an exact miss, multiple basename candidates fail closed with `ambiguous basename match: <sorted paths>` (`:553-554`), while zero or one candidate yields `no coverage data for <file>` (`:556`). Basename is never accepted as a substitute for an exact match; no wrong-file selection.

**Source:** `src/adapters/python/collector.ts:441-465` (`parseCoverageReport` — lcov branch `:446-453`, coverage.py JSON branch `:456-464`), `src/providers/coverage.ts:292/313/338-343` (format detection), `:348-353/545-556` (file identity matching), `tests/adapters/python/fixtures/coverage.json`, `tests/adapters/python/fixtures/coverage.lcov`.

### Mutation

Mutation is unsupported in v1: the collector emits `mutation_score` with `availability: UNKNOWN` and gap reason `'no mutation report supplied'` (`collector.ts:500-510` per-declaration, `:614-624` subject-level).

**Source:** `src/adapters/python/support.ts:52` (`NO_MUTATION_REPORT = 'no mutation report supplied'`), `src/adapters/python/collector.ts:500-510`, `:614-624`.

### Known gaps

| Gap                                    | Gap reason (verbatim from `support.ts`) | Trigger                                                                                                                                                                                                                                                         |
| -------------------------------------- | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| hypothesis `@given` / property-based   | — (counted, not a gap)                  | `@given`-decorated test: body asserts counted, `availability: KNOWN`, `coverage: PARTIAL`, record tagged `property_based: true`; count not case-exhaustive (`decoratedWithGiven`, `collector.ts:381-387`; `testEvidence` `:713-737`; subject reason `:818-822`) |
| Unrecognized assertion shape           | `'unsupported-form'`                    | any assert not in `SUPPORTED_ASSERTION_FORMS`                                                                                                                                                                                                                   |
| Unparseable or missing coverage report | `'unparseable-coverage-report'`         | report path given but not parseable (`collector.ts:644-655`)                                                                                                                                                                                                    |

**`@given` consumer contract.** Key on the verdict, never on `availability`: a real `@given` test now carries `value > 0` with `availability: KNOWN` and `coverage: PARTIAL`, yet CT-INT-001 stays INDETERMINATE (PARTIAL → completeness guard). `property_based: true` is detection-affirmative only — its absence is NEVER negative evidence about a test's nature. The key is JSON-only and present-only (never `false`), appended after `unclassified_constructs` (`src/reporters/json.ts:119`); `REPORT_SCHEMA_VERSION` stays `'0.6'` and SARIF is unchanged.

**Source:** `src/adapters/python/support.ts:49` (`UNSUPPORTED_FORM_GAP = 'unsupported-form'`), `:55` (`UNPARSEABLE_REPORT_GAP = 'unparseable-coverage-report'`), `:52` (`NO_MUTATION_REPORT = 'no mutation report supplied'`).
---

## Framework Detection

Detection is deterministic. **Runtime evidence** — import declarations plus the one `vi.*` identifier signal — is authoritative. When there is none, a single **derived** fallback recognizes the bare-global test shape and records that inference honestly.

Runtime evidence (authoritative):

1. Only runtime imports count (type-only imports are ignored).
2. `jest` or a `JEST_RUNTIME_SPECIFIERS` subpath → Jest; `vitest` or `vitest/*` → Vitest; `bun:test` → Bun (`derived: false`).
3. A member call `vi.<name>(...)` on the bare identifier `vi` → Vitest. This is the one runtime identifier-usage signal, because Vitest's `globals: true` exposes `vi` globally and a globals-enabled file needs no import. A property named `vi` on another object (`obj.vi.fn()`) or a longer identifier (`myvi.fn()`) is not the global and is ignored.
4. Two different frameworks detected → `MIXED_FRAMEWORK` (not first-wins). A Jest import plus `vi.*` usage is `MIXED_FRAMEWORK`.

Derived fallback (only when steps 1–4 found nothing):

5. A file that declares a bare **fully-supported** `it(...)`/`test(...)` call site **and** calls bare `expect(...)`, with no framework import and **no** local binding of `it`/`test`/`describe`/`expect`, is reported as `jest` with `derived: true` (`Provenance.DERIVED`, not a runtime observation). The collector publishes `framework_detection: PARTIAL` in `capabilities` and names the inference in the `assertion_count` evidence `reason`.
   - **Only the bare declaration form counts:** modifier/chained declarations (`it.each(t)(...)`, `test.concurrent.only(...)`) do **not** trigger the fallback. Their bodies are not scanned and are reported as unsupported-form gaps, so they must never be the reason a file is labelled `jest`.
   - **Why conservative:** bare `describe`/`it`/`test`/`expect` globals are shared by Jest, Mocha, Chai, Jasmine and Vitest, so the shape cannot be told apart statically. A file derived as `jest` may actually run under Mocha/Chai; assertions are therefore counted **only** when the matcher matches a `SUPPORTED_ASSERTION_FORMS` entry. An unsupported (unmapped) matcher form (e.g. `expect(x).to.be.true`) is recorded as an unclassified construct → `PARTIAL` → `INDETERMINATE`, never a fabricated zero; the mapped chai `expect(x).to.equal(y)` / `to.eql(y)` and should.js `.should.equal(...)` / `.should.eql(...)` forms are supported (form IDs `chai-to-equal` / `should-to-equal`).
   - **`expect(` is required:** a file whose assertions live only in an unsupported API (supertest's fluent `.expect(200)`, chai, should) is left `UNKNOWN_FRAMEWORK`/`UNSUPPORTED`, so an unseen assertion can never be read as a proved zero-assertion `FAIL` (case-30).
   - **Imported names suppress the fallback:** `import { it } from 'mocha'`, `import type { it } from 'vitest'`, or any import binding of `it`/`test`/`describe`/`expect` makes those identifiers local, not globals (see case-10, case-26).

6. No runtime framework evidence and no bare-global declaration shape → `UNKNOWN_FRAMEWORK` → `UNSUPPORTED`.
7. No other heuristic on identifier usage: a variable or property named `expect` (e.g. `expect.extend(...)` at file scope with no declaration) still does not imply Jest.

**Source:** `src/adapters/typescript/support.ts:170` (`detectFrameworkDetail`), `src/adapters/typescript/support.ts:217` (`detectFramework`), `src/adapters/typescript/support.ts:253` (`isBareTestDeclarationCall`), `src/adapters/typescript/support.ts:265` (`isBareExpectCall`), `src/adapters/typescript/support.ts:226` (`collectImportedNames`), `src/adapters/typescript/support.ts:176` (`isGlobalViMemberCall`), `src/adapters/typescript/support.ts:99` (`JEST_RUNTIME_SPECIFIERS`), `src/adapters/typescript/support.ts:191` (`isTypeOnlyImport`), `src/adapters/typescript/collector.ts:89` (`FRAMEWORK_DERIVED_REASON`), `case-28-global-vi` (fixture 28), `case-29-bare-global-jest` (fixture 29), `case-30-bare-global-without-expect` (fixture 30).

---

## Vitest-Specific Forms

Vitest and Jest are treated symmetrically for the **supported** forms (bare `it`/`test` declarations, the 28 assertion matchers, the `vi.*` global signal). Eight fixtures (cases 31–38) document Vitest declaration and matcher shapes; `it.skip`/`it.skipIf`, `it.each` over a non-literal table (and its tagged-template form) and the `toBeCloseTo` matcher remain **unsupported** and produce INDETERMINATE or FAIL per the rules that apply to the equivalent Jest forms; a literal array table is counted `rows x assertions`, exactly like its Jest counterpart.

| Form                                                                             | Fixture | Status                                   | Completeness | Availability | `rule_result` | `reason_contains`                                                |
| -------------------------------------------------------------------------------- | ------- | ---------------------------------------- | ------------ | ------------ | ------------- | ---------------------------------------------------------------- |
| `it.each([[...]])(name, fn)` — literal array table (counted `rows x assertions`) | case-31 | No gap (countable)                       | COMPLETE     | KNOWN        | PASS          | `[]`                                                             |
| `it.each\`template\`` — tagged-template form                                     | case-32 | UNSUPPORTED-form gap                     | INCOMPLETE   | UNKNOWN      | INDETERMINATE | `["it.each", "not a supported test declaration form"]`           |
| `it.todo('name')` — declaration-only, no body                                    | case-33 | DECLARATION-ONLY gap                     | COMPLETE     | KNOWN        | FAIL          | `["it.todo", "declares no executable test body"]`                |
| `it.skip('name', fn)` — modifier with body                                       | case-34 | UNSUPPORTED-form gap                     | INCOMPLETE   | UNKNOWN      | INDETERMINATE | `["it.skip", "not a supported test declaration form"]`           |
| `it.skipIf(cond)('name', fn)` — conditional modifier                             | case-35 | UNSUPPORTED-form gap                     | INCOMPLETE   | UNKNOWN      | INDETERMINATE | `["it.skipIf", "not a supported test declaration form"]`         |
| Exported test fn (`export function testFoo() { … }`) — no `it`/`test` call site  | case-36 | No declaration recognized                | COMPLETE     | KNOWN        | FAIL          | `[]` (0 assertions, no declaration gap)                          |
| `.not.toThrow()` — negated matcher                                               | case-37 | Supported (`expect-not-to-throw`)        | COMPLETE     | KNOWN        | PASS          | `[]`                                                             |
| `toBeCloseTo` unsupported; `toHaveLength`/`toBeGreaterThan` now supported        | case-38 | Partial — `toBeCloseTo` unsupported form | INCOMPLETE   | UNKNOWN      | INDETERMINATE | `["expect matcher is not one of the supported assertion forms"]` |

**Why these are INDETERMINATE, not FAIL:** The unsupported-form gaps that remain (`it.each` over a non-literal or tagged-template table, `it.skip`, `it.skipIf`, and the `toBeCloseTo` matcher in case-38) carry `availability: UNKNOWN`, so `unknown_evidence_policy` (default INDETERMINATE) applies — see [Five Declaration Gaps](#five-declaration-gaps-each-gets-its-own-record). `.not.toThrow()` (case-37) moved to a supported form and is now PASS; `toHaveLength`/`toBeGreaterThan` (case-38) likewise; case-31's literal `it.each([[1, 2]])` moved to the countable literal-table model and is now PASS with `value: 1`. The two FAIL outcomes (`it.todo`, exported-test-fn) have `availability: KNOWN` with `value: 0`; CT-INT-001 requires at least one assertion, so 0 asserts FAIL.

**Supported Vitest forms (unchanged from Jest):** bare `it('name', fn)` / `test('name', fn)` with inline body; all 28 assertion matchers on `expect(...)` chains (including the 6 sync `not.<matcher>` negations); `vi.<name>(...)` global member calls as a Vitest runtime signal. These behave identically to their Jest counterparts.

**Source:** `case-31-vitest-it-each-array`, `case-32-vitest-it-each-template`, `case-33-vitest-it-todo`, `case-34-vitest-it-skip`, `case-35-vitest-it-skipif`, `case-36-vitest-exported-test-fn`, `case-37-vitest-not-to-throw`, `case-38-vitest-matchers`.

---

## Supertest HTTP Assertion Chains

The product recognizes two supertest/superagent fluent assertion forms on a chain whose root is **not** `expect(...)` but an HTTP request call. The terminal `.expect(...)` argument count selects the form:

| Form ID                   | Terminal call shape                       | Syntax Example                                 |
| ------------------------- | ----------------------------------------- | ---------------------------------------------- |
| `supertest-expect-status` | `.expect(status)` (1 argument)            | `request(app).get('/').expect(201)`            |
| `supertest-expect-body`   | `.expect(status, body, …)` (2+ arguments) | `request(app).get('/').expect(201, 'Created')` |

**Recognized chain shape:** `request(app).<method>(path)[.<chain>].expect(...)` where `<method>` ∈ `{get, post, put, patch, delete, head, options}` (`SUPERTEST_HTTP_METHODS`, `support.ts:375`). The root must not be the bare `expect` identifier — a jest-style `expect(...)` chain is classified by the 11 forms above. The terminal `.expect(...)` may carry a trailing callback (e.g. `done`); that argument counts toward the 2+ rule, so `.expect(201, done)` classifies as `supertest-expect-body`.

**Local-variable binding resolution:** when the chain root is an identifier that is not `expect` and the chain itself carries no HTTP verb, `isSupertestChain` resolves that identifier to its enclosing `VariableDeclaration` initializer (nearest statement-list scope) and re-walks the initializer's chain for a verb. So `const test = request(app).post('/'); test.expect(413)` is recognized (verb-in-initializer), while a local variable whose initializer has no verb (`const h = makeThing(); h.expect(413)`) stays unrecognized. Resolution binds only declarations positioned **before** the use site — a use-before-declare forward reference (`res.expect(413); const res = req(app).post('/')`, const TDZ or var hoist) stays unrecognized. Fixtures: `case-56-supertest-local-var` and `case-58-supertest-local-var-chain` (recognized), `case-59-supertest-nearmiss-no-verb-initializer` (near-miss, stays unrecognized).

**Corpus-verified scope:** express corpus, `checktest-corpus/express/test/res.sendStatus.js:17,29,41` (clone of expressjs/express; supertest `.expect(…)` chains). Fixture `case-40-supertest-chains`: 2 assertions, `COMPLETE`/`KNOWN`/`PASS`).

**Still unsupported (unchanged):** node `assert.*` (namespace in `UNSUPPORTED_ASSERTION_NAMESPACES`) and unmapped chai/should chains (e.g. `expect(x).to.be.true`, `expect(x).to.have.nested.property(y)`) remain unsupported-form gaps; the mapped chai `expect(x).to.equal(y)` / `to.eql(y)` and should.js `.should.equal(...)` / `.should.eql(...)` forms are classified as `chai-to-equal` / `should-to-equal`. Unmapped expect-rooted chains and namespace-member chains land in the unsupported reporting path (`collector.ts:675` expect-rooted unsupported matcher; `:682` namespace check) → `PARTIAL` → `UNKNOWN` → `INDETERMINATE`, not silently dropped or read as zero. Other fluent chains (non-expect, non-namespace terminals) stay null-recorded per the pre-existing heuristic gap (`support.ts:63-65`).

**Source:** `src/adapters/typescript/support.ts:375` (`SUPERTEST_HTTP_METHODS`), `support.ts:437-450` (`isSupertestChain`, incl. binding resolution), `support.ts:459-460` (classifyForm supertest branch), `src/adapters/typescript/collector.ts:671-680` (unsupported expect-chain reporting path), `src/adapters/typescript/collector.ts:682-690` (namespace check), `tests/adapters/support.test.ts` (supertest chain forms describe), `case-40-supertest-chains`, `case-56-supertest-local-var`, `case-58-supertest-local-var-chain`, `case-59-supertest-nearmiss-no-verb-initializer`.

---

## Per-Test Evidence Granularity (v0.3)

### What Counts as One Test

One test = **one `it` / `test` call site** in the source file. The collector locates every declaration (`src/adapters/typescript/collector.ts:556-569` `findTestDeclarations`) and assigns a deterministic identity:

```
<file>#<declaration>@<line>
```

Example: `sample.test.ts#it@2` for `it('adds', () => { ... })` on line 2.

The identity uses the **declaration form as written** (`declaration` field): `it`, `test`, `it.each`, `test.each`, `it.skip`, `it.only`, `it.todo`, `it.failing`, `it.concurrent`, `it.skipIf`, `it.runIf`, or any unrecognized modifier chain (e.g., `test.concurrent.only`).

Declarations are reported in **source order** (AST walk order at `collector.ts:519-528`). This order is deterministic — no counters, no clock, no reordering.

### Five Declaration Gaps (Each Gets Its Own Record)

Every declaration receives a `TestScopeResult` (`src/core/analysis.ts:97-103`) with its own evidence and `declaration_gap` field. Five gap forms are **never silently dropped**:

`declaration_gap` holds the human-readable reason string itself (null on a fully scanned test), so the gap kind is readable from the text; the values below are verbatim from `support.ts:793-807` (`declarationGapReason`).

| Gap Kind             | Forms                                                                                                                                                  | `declaration_gap` Value                                                                                                            | Coverage                                                                  | Availability                                                                                                     | Can FAIL? |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------- |
| **declaration-only** | `it.todo('name')`, and any no-body form (`it.skip('name')`)                                                                                            | `"'it.todo' declares no executable test body; it contributes no assertions"`                                                       | UNAVAILABLE                                                               | UNKNOWN                                                                                                          | **Never** |
| **unresolved-body**  | `it('name', helperFn)`                                                                                                                                 | `"'it' body is not an inline function; the collector cannot resolve or scan it"`                                                   | PARTIAL                                                                   | UNKNOWN                                                                                                          | **Never** |
| **unsupported-form** | `it.each(<non-literal table>)`, `it.skip`, `it.only`, `it.failing`, `it.concurrent`, `it.skipIf`, `it.runIf`, unrecognized modifier, chained modifiers | `"'it.each' is not a supported test declaration form; how often its body runs cannot be established statically"`                   | PARTIAL                                                                   | UNKNOWN                                                                                                          | **Never** |
| **conditional**      | `(c ? it.skip : it)(...)`, `(c ? it : helper)(...)`, `(flag && it.skip)(...)`, `(cond                                                                  |                                                                                                                                    | it)(...)` (compound callees; one or both operands resolve to a test root) | `"'it.conditional' is a conditional declaration (...); which declaration runs cannot be established statically"` | PARTIAL   | UNKNOWN | **Never** |
| **aliased**          | `const t = it; t(...)` / `let t = it; t(...)` (verified in-file alias)                                                                                 | `"'it.aliased' is declared through a verified in-file test alias (it); the collector reports it without establishing how it runs"` | PARTIAL                                                                   | UNKNOWN                                                                                                          | **Never** |

The gap kind is decided by (has inline callback) × (has modifier) at `collector.ts:546-554`, so `it.skip('name')` — a modifier form with no body at all — lands in **declaration-only**, not **unsupported-form**: no body exists to scan, and the reason still names the form (`'it.skip'`), so the modifier is never lost.

**Conservative non-FAIL rule:** A declaration with `availability: UNKNOWN` (all three gaps: declaration-only, unresolved-body, unsupported-form) is **never** read as zero assertions and turned into FAIL. The rule's `unknown_evidence_policy` applies (default `INDETERMINATE`). This is enforced per test, not file-wide .

A `declaration-only` form (`it.todo`) has no body to scan, so it gets its **own** record with no value, `coverage.status: UNAVAILABLE` and availability `UNKNOWN` (`src/adapters/typescript/collector.ts:400-423` testScopeResult — the gap→coverage mapping and the value/availability pair, `src/core/evidence.ts:99-109`) — a record that can never become the basis of a FAIL verdict. Its analysis completeness stays `COMPLETE` (`collector.ts:487-488`): the declaration form itself was fully understood.

### Declaration Boundary Enforcement

- An assertion found in one declaration's body is **never** attributed to another (`src/adapters/typescript/collector.ts:683-701` `collectTestBodyFindings` returns findings per declaration; `collector.ts:644-646` stops a scan at a nested declaration node)
- A conflict on test A's evidence record never alters test B's verdict (`src/core/evaluation.ts:147-172` `evaluateTests` runs `decide` on each scope independently)
- A gap on test A's record leaves test B's value, availability and `declaration_gap` byte-identical (`tests/adapters/collector.test.ts:418-436` asserts the `it.todo` sibling case)
- The file-level `evidence` record remains the aggregate for backward compatibility

### Framework Detection Stays File-Scoped

Per-test framework detection is **impossible** because imports are module-scoped. A mixed-framework file is `UNSUPPORTED` at the file level and emits **no per-test records** (a per-test PASS on an unsupported file would be an over-claim).

---

## Provenance Reachability

Every evidence record carries a `provenance` value (`src/core/evidence.ts:14-18`) that identifies where the value came from — not how certain it is.

| Provenance | Producer                                                                                                                                                                                                                                                                                  | Reachable                                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIRECT`   | `src/adapters/typescript/collector.ts:267` (failed scan), `:294` (unsupported framework), `:336` (file-level aggregate record), `:408` (per-declaration record)                                                                                                                           | YES — 4 sites in the AST collector                                                                                                                                                     |
| `DERIVED`  | `src/adapters/typescript/regex-assertion-count.ts:51` (regex stub that produces the fixture-13 conflict)                                                                                                                                                                                  | YES — test-only stub; no `src/` module imports it                                                                                                                                      |
| `EXTERNAL` | `src/providers/coverage.ts:90` (Istanbul file record), `:146` (c8 file record), `:281` (missing-file fallback), `:331` (per-declaration record); `src/providers/mutation.ts:194` (unavailable revision), `:210` (scoring failure), `:225` (scored record), `:360` (missing-file fallback) | YES — reachable via the coverage provider (file-level + per-declaration by line-range overlap, with `location` on per-declaration records) and the mutation provider (file-level only) |

This is documentation of reachability, not a test guarantee: `DIRECT` and `DERIVED` are observed in the AST collector, and `EXTERNAL` is now observed reachable via the coverage provider (file-level + per-declaration by line-range overlap) and the mutation provider (file-level only). The coverage provider now populates `location` on per-declaration records; the mutation provider does not. Mutation has no per-declaration attribution.

Provenance note: the `DERIVED` producer (`regexAssertionCount`, the regex stub) is a test-only fixture input — imported only by the fixture tests, never by a `src/` module — so it does not produce authoritative evidence for a run (see [Limitations §8](./limitations.md#8-regex-stub-is-a-stub-fixture-13)).

---

## Evidence Strength (D10)

`evidenceStrength` on an `EvidenceRecord` records **how** an assertion was established, along the syntax → execution axis. It is orthogonal to `provenance` and `availability`. Full contract: [Limitations §24](./limitations.md#24-evidence-strength-contract).

### TypeScript (jest/vitest)

Classification by `classifyFormStrength` (`src/adapters/typescript/regex-assertion-count.ts:69`) over per-declaration findings; weakest finding decides (file-level and per-declaration records both use it).

| Construct                                                           | Strength                |
| ------------------------------------------------------------------- | ----------------------- |
| Straight-line module-level assertion (all 6 straight-line rules)    | `EXECUTION_ESTABLISHED` |
| Assertion nested in helper/branch/callback, or modifier declaration | `SYNTAX_OBSERVED`       |
| Unclassifiable matcher / gapped declaration with no classified form | `UNSUPPORTED`           |

### Python (pytest/unittest)

Classification in `countAsserts` (native `src/adapters/python/collector.ts:374-409`, and `AST_SCRIPT` `:136-156`); weakest-strength aggregation at subject level (`aggregateSubjectStrength`, `:752-768`).

| Construct                                                                                 | Strength                                                   |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| pytest/unittest straight-line body assertion (class-method containment is NOT nesting)    | `EXECUTION_ESTABLISHED`                                    |
| Assertion inside a helper called from the body, or inside `if`/`for`/`while`/`try` branch | `SYNTAX_OBSERVED`                                          |
| `@given`-decorated test (assertions counted, tagged `property_based: true`)               | `SYNTAX_OBSERVED` (`CollectionStatus.PARTIAL` retained)    |
| Non-pytest `.raises` receiver form (`foo.raises(Exception)`, `self.assertRaises`)         | counted in `totalAsserts`, `UNSUPPORTED` (both substrates) |

### Orthogonality

`evidenceStrength` never turns `Availability.UNKNOWN` into `KNOWN`, and an observed form is never upgraded to execution-established by inference.
