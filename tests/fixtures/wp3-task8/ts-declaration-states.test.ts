// WP3 task 8 regression fixture — TypeScript modifier declarations.
// INPUT to collectAnalysis only: tests/fixtures/ is ignored by jest and tsc.
import { expect, it } from '@jest/globals';

it.skip('skipped declaration', () => {
  expect(1).toBe(1);
});

it.only('focused declaration', () => {
  expect(1).toBe(1);
});

it.todo('pending declaration');

it('ordinary declaration', () => {
  expect(1).toBe(1);
});
