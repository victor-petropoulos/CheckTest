// Case 66 — negated called-with matcher family (plan 2026-12-28 item 1, T5).
// Sync `.not.` on toHaveBeenCalledWith, toBeCalledWith (alias → same form ID),
// toHaveBeenNthCalledWith and toHaveBeenLastCalledWith. Straight-line it() body.
//
// INPUT to collectAnalysis — not executed by jest (jest.config.js
// testPathIgnorePatterns) and not typechecked (tsconfig exclude).
import { expect, it } from '@jest/globals';

const fn = jest.fn();

it('negated called-with matcher forms', () => {
  expect(fn).not.toHaveBeenCalledWith(1);
  expect(fn).not.toBeCalledWith(2);
  expect(fn).not.toHaveBeenNthCalledWith(1, 3);
  expect(fn).not.toHaveBeenLastCalledWith(4);
});
