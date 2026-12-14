// Case 55 — dynamic it.each tables (T8 RED fixture; stays-UNKNOWN guard for T9).
// §6 UPDATE (2026-12-13, plan P2-11): `rows` is an in-file const whose
// initializer is a literal array, so that table IS statically countable now
// (same-file, order-guarded, literal-array initializer — support.ts
// findEnclosingInitializer) and its declaration counts 2 rows x 1 assertion.
// The computeRows() call table and any template/computed/env-derived table
// remain NOT countable -> unsupported-form gap stays on the file-level record
// -> value 2 with availability UNKNOWN, coverage PARTIAL, completeness
// INCOMPLETE, CT-INT-001 verdict INDETERMINATE (unknown_evidence_policy), a
// number that can never be read as a zero-assertion FAIL.
//
// INPUT to collectAnalysis — not executed by jest (jest.config.js
// testPathIgnorePatterns) and not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

const rows: ReadonlyArray<Array<number>> = [[1, 2], [3, 4]];

it.each(rows)('dynamic adds %i', (a: number, b: number) => {
  expect(a + b).toBeGreaterThan(0);
});

it.each(computeRows())('computed adds %i', (a: number, b: number) => {
  expect(a + b).toBeGreaterThan(0);
});

function computeRows(): Array<Array<number>> {
  return [[1, 2]];
}
