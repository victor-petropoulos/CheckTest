import { expect, it } from '@jest/globals';
import { add } from '../src/calc';

it('adds two numbers', () => {
  expect(add(1, 2)).toBe(3);
});
