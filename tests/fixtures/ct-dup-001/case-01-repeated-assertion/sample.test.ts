// Fixture case-01 — positive: one assertion expression repeated verbatim inside
// a single test declaration (CT-DUP-001 challenge set, unregistered prototype).
//
// INPUT ONLY — never executed by jest (testPathIgnorePatterns) and not
// typechecked (tsconfig exclude). The collector emits no
// `duplicate_assertion_candidate` evidence yet (contract §2.2); the sidecar's
// designed evidence stands in for the adapter evidence the prototype requires.
import { expect, it } from '@jest/globals';

it('repeats the same assertion', () => {
  let total = 1;
  total += 1;
  expect(total).toBe(2);
  total -= 1;
  total += 1;
  expect(total).toBe(2);
});
