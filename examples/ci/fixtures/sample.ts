// Synthetic CI sample: one declared test with no assertion.
// Under --type UNIT with CT-INT-001 this is FAIL (assertion_count 0, KNOWN).
// Deliberately named sample.ts (not *.test.ts) so the repo Jest suite never
// collects it (same convention as examples/agent-workflow/fixtures).
describe('ci sample', () => {
  it('runs without verifying anything', () => {
    const unused = 1 + 1;
    void unused;
  });
});
