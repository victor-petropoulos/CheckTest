// Case 61 — a LOCAL `vi` binding, not the Vitest global (P1-18, limitations §18).
//
// The local object exposes the same member names (`fn`, `mock`) the Vitest
// global does, but it is an in-file binding, so `vi.<name>(...)` is not
// runtime evidence of vitest. With no framework import and no bare test
// declaration, the honest answer is UNSUPPORTED — never a vitest mislabel.
// INPUT to collectAnalysis — not executed by jest (testPathIgnorePatterns) and
// not typechecked (tsconfig exclude).
const vi = { fn: () => () => 1, mock: () => undefined };

const spy = vi.fn();
vi.mock('./mod');

export { spy };
