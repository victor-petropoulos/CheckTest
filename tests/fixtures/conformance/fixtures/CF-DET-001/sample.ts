import { it, expect } from 'vitest';
it('uses unseeded randomness', () => {
  const value = Math.random();
  expect(value).toBeLessThan(1);
});
