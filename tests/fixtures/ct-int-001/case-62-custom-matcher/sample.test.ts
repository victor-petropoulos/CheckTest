// Case 62 — a custom matcher outside the supported assertion forms (WP3 task 8).
//
// `expect(1).toStrictEqualCustom(1)` is an assertion-like construct the adapter
// cannot classify: the matcher name is not one of the supported assertion forms.
// The honest result is INCOMPLETE recognition / PARTIAL coverage / UNKNOWN
// availability / NO value — never a fabricated zero and never a silent PASS.
// CT-INT-001 therefore reports INDETERMINATE (coverage below COMPLETE), not PASS.
//
// INPUT to collectAnalysis — not executed by jest (testPathIgnorePatterns) and
// not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('uses a custom matcher', () => {
  expect(1).toStrictEqualCustom(1);
});