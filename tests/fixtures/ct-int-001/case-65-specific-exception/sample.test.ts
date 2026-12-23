// Case 65 — a specific exception class (WP3 task 8).
//
// `toThrow(TypeError)` is a specific-subclass expectation: the collector records
// it as `expected: 'specific-subclass'` (per-declaration `exception_specificity`),
// and CT-EXC-001 must report PASS — no broad assertion. CT-INT-001 PASSes the
// file scope; the broadness verdict is per-declaration.
//
// The sidecar pins the file-scope CT-INT-001 verdict AND the per-declaration
// CT-EXC-001 verdict via the additive `decl_rule_result` field (decl_rule).
//
// INPUT to collectAnalysis — not executed by jest (testPathIgnorePatterns) and
// not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('specific exception class', () => {
  expect(() => { throw new TypeError('x'); }).toThrow(TypeError);
});