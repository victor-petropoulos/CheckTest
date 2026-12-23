// WP3 task 8 regression fixture — fake timers exempt the wall-clock read (R4).
// INPUT to collectAnalysis only: tests/fixtures/ is ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it('uses fake timers before reading the clock', () => {
  jest.useFakeTimers();
  const now = Date.now();
  expect(now).toBeDefined();
});
