// Case 63 — a dynamic exception class (WP3 task 8).
//
// `toThrow(exc)` where `exc` is a variable is a dynamic expectation: the
// collector records it as `expected: 'dynamic'` (per-declaration
// `exception_specificity`), and CT-EXC-001 must report INDETERMINATE — never
// FAIL and never a silent PASS. CT-INT-001 still PASSes the file scope (the
// assertion count is established); the broadness verdict is per-declaration.
//
// The sidecar pins the file-scope CT-INT-001 verdict AND the per-declaration
// CT-EXC-001 verdict via the additive `decl_rule_result` field (decl_rule).
//
// INPUT to collectAnalysis — not executed by jest (testPathIgnorePatterns) and
// not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('dynamic exception class', () => {
  const exc = pickException();
  expect(() => { throw exc; }).toThrow(exc);
});