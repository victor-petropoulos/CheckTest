// Case 46 — unsupported assertion APIs (adversarial, Phase 1d).
//
// Node `assert.equal` stays outside the supported assertion forms (the
// `assert` namespace is in UNSUPPORTED_ASSERTION_NAMESPACES). chai-style
// `expect(x).to.equal(y)` IS a supported form (chai-to-equal, P3-18).
// The assert call is recorded as an unclassified construct with a reason
// (collector unclassified-namespace branch). The chai call counts toward
// the assertion count; the unclassified assert keeps availability UNKNOWN,
// coverage PARTIAL, completeness INCOMPLETE, INDETERMINATE.
import { expect, it } from '@jest/globals';

it('mixes unsupported assertion APIs', () => {
  assert.equal(1, 1);
  expect(1).to.equal(1);
});
