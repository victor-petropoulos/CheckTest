// Case 46 — unsupported assertion APIs (adversarial, Phase 1d).
//
// Node `assert.equal` stays outside the supported assertion forms (the
// `assert` namespace is in `UNSUPPORTED_ASSERTION_NAMESPACES`,
// src/adapters/typescript/support.ts). chai-style `expect(x).to.equal(y)` IS
// a supported form (form ID `chai-to-equal`, src/adapters/typescript/support.ts
// `classifyForm` chai/should chain classification, P3-18). The assert call is
// recorded as an unclassified construct (reason "could not be
// classified ... 'assert' is not a supported assertion form"); the chai call
// counts toward the assertion count. The unclassified assert keeps the
// evidence non-COMPLETE: coverage PARTIAL, completeness INCOMPLETE,
// INDETERMINATE; the unclassified construct is never a fabricated zero.
import { expect, it } from '@jest/globals';

it('mixes unsupported assertion APIs', () => {
  assert.equal(1, 1);
  expect(1).to.equal(1);
});
