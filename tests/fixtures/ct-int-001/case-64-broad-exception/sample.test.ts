// Case 64 — a broad base-class exception (WP3 task 8).
//
// `toThrow(Error)` is an explicit base-class expectation: the collector records
// it as `expected: 'base-class'` (per-declaration `exception_specificity`), and
// CT-EXC-001 must report FAIL — broadness is a shape, not a defect claim.
// CT-INT-001 still PASSes the file scope; the broadness verdict is per-declaration.
//
// The sidecar pins the file-scope CT-INT-001 verdict AND the per-declaration
// CT-EXC-001 verdict via the additive `decl_rule_result` field (decl_rule).
//
// INPUT to collectAnalysis — not executed by jest (testPathIgnorePatterns) and
// not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('broad exception class', () => {
  expect(() => { throw new Error('x'); }).toThrow(Error);
});