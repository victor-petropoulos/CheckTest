// Fixture case-03 — boundary: the same assertion expression in two sibling test
// declarations (CT-DUP-001 challenge set). Scope is ONE declaration, so no
// fingerprint repeats within either declaration.
//
// INPUT ONLY — never executed by jest (testPathIgnorePatterns) and not
// typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

it('first sibling asserts', () => {
  const value = 1;
  expect(value).toBe(1);
});

it('second sibling asserts the same text', () => {
  const value = 2;
  expect(value).toBe(1);
});
