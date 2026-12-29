// Case 67 — test.each over an `as const` literal table (plan 2026-12-28 item 2, T9).
// The `as const` wrapper unwraps to the underlying 3-row literal ArrayExpression:
// 3 rows x 1 straight-line assertion = 3 established assertions.
//
// INPUT to collectAnalysis — not executed by jest (jest.config.js
// testPathIgnorePatterns) and not typechecked (tsconfig exclude).
import { expect, test } from '@jest/globals';

test.each([[1, 2], [3, 4], [5, 6]] as const)('adds %i+%i', (a: number, b: number) => {
  expect(a + b).toBeGreaterThanOrEqual(3);
});
