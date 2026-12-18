import { expect, it } from '@jest/globals';

it('uses a computed matcher', () => {
  const matcher = getMatcherName();
  expect(1 + 1)[matcher](2);
});
