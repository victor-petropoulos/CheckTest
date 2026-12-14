// P1-7 — unknown assertion namespace (docs/limitations.md §7).
// Not executed by jest (see jest.config.js testPathIgnorePatterns) and not
// typechecked (tsconfig exclude).
//
// `customAssert` is not in UNSUPPORTED_ASSERTION_NAMESPACES, so before P1-7 the
// call was silently dropped and this body read as a zero-assertion COMPLETE
// scan (CT-INT-001 FAIL). It is now recorded as an unclassified construct via
// the existing form:null path: coverage PARTIAL, assertion_count availability
// UNKNOWN, per-declaration `unclassified_constructs { count: 1 }` →
// CT-INT-001 INDETERMINATE and CT-INT-004 INDETERMINATE (never FAIL).
import { it } from '@jest/globals';

it('uses an unknown assertion namespace', () => {
  customAssert.equal(1, 1);
});
