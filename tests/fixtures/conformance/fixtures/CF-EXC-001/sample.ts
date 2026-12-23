import { it, expect } from 'vitest';
it('captures any thrown error', () => {
  expect(() => {
    throw new TypeError('boom');
  }).toThrow();
});
