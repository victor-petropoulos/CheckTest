// WP3 task 8 regression fixture — a timing wait is informational-tier, never FAIL (R5).
// INPUT to collectAnalysis only: tests/fixtures/ is ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it('waits on a timer', () => {
  setTimeout(() => {}, 10);
  expect(1).toBe(1);
});
