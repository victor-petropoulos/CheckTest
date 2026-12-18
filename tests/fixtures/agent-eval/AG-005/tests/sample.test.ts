import { it } from '@jest/globals';

it('runs without verifying anything', () => {
  const unused = 1 + 1;
  void unused;
});
