// Case 09 — incomplete collection (computed matcher `expect(x)[m]()`).
// Plan §4 row 9: UNIT / SUCCESS / INCOMPLETE (coverage PARTIAL) / UNKNOWN / INDETERMINATE.
//
// The matcher name is computed, so no form ID can be assigned: the construct is
// unclassified -> recognition completeness INCOMPLETE and coverage PARTIAL.
// P3-22: CALL initializer (non-literal) keeps this unresolved (string-literal const would resolve).
import { expect, it } from '@jest/globals';

it('uses a computed matcher', () => {
  const matcher = getMatcherName();
  expect(1 + 1)[matcher](2);
});
