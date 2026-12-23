// WP3 task 8 regression fixture — a visible constant seed exempts the signal (R4).
// INPUT to collectAnalysis only: tests/fixtures/ is ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it('seeds the generator first', () => {
  faker.seed(42);
  const value = Math.random();
  expect(value).toBeLessThan(1);
});
