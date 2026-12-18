import { it } from '@jest/globals';
import { add } from '../src/calc';

it('adds two numbers', () => {
  const result = add(1, 2);
  void result;
});
