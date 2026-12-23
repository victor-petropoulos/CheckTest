// Fixture case-05 — adversarial: an assertion inside a loop body (CT-DUP-001
// challenge set). No loop analysis exists, so the single source line is
// reported as repeated occurrences at the same location — a documented known
// false positive (contract §6/§10).
//
// INPUT ONLY — never executed by jest (testPathIgnorePatterns) and not
// typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('repeats the assertion inside a loop body', () => {
  for (let i = 0; i < 3; i++) {
    expect(i).toBeLessThan(3);
  }
});
