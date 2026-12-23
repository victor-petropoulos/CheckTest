// Fixture case-02 — negative: two syntactically different assertions with the
// same intent (CT-DUP-001 challenge set). The rule compares exact expression
// text, not meaning, so no fingerprint repeats.
//
// INPUT ONLY — never executed by jest (testPathIgnorePatterns) and not
// typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('asserts the same intent two ways', () => {
  const ready = true;
  expect(ready).toBe(true);
  expect(ready).toBeTruthy();
});
