// WP3 task 8 regression fixture — unseeded randomness (high-confidence tier).
// INPUT to collectAnalysis only: tests/fixtures/ is ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it('reads unseeded randomness', () => {
  const value = Math.random();
  expect(value).toBeLessThan(1);
});
