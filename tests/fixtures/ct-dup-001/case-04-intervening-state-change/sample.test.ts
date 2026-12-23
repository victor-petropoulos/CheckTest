// Fixture case-04 — adversarial: identical assertions separated by a state
// change (`count++`) (CT-DUP-001 challenge set). No state/control-flow analysis
// exists, so the repetition is reported anyway — a documented known false
// positive (contract §10).
//
// INPUT ONLY — never executed by jest (testPathIgnorePatterns) and not
// typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('repeats the assertion after a state change', () => {
  let count = 0;
  expect(count).toBe(0);
  count++;
  expect(count).toBe(0);
});
