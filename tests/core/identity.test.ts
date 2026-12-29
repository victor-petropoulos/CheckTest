import { runIdentity } from '../../src/core/identity';

describe('runIdentity', () => {
  it('returns a deterministic run:sha256-16 id and revPinned=false when sourceRevision is undefined', () => {
    const a = runIdentity(['tests/a.test.ts'], ['R1'], undefined);
    const b = runIdentity(['tests/a.test.ts'], ['R1'], undefined);
    expect(a).toEqual(b);
    expect(a.id).toMatch(/^run:[0-9a-f]{16}$/);
    expect(a.revPinned).toBe(false);
  });

  it('returns revPinned=true and includes sourceRevision in the identity when provided', () => {
    const pinned = runIdentity(['tests/a.test.ts'], ['R1'], 'abc123');
    const unpinned = runIdentity(['tests/a.test.ts'], ['R1'], undefined);
    expect(pinned.revPinned).toBe(true);
    expect(unpinned.revPinned).toBe(false);
    expect(pinned.id).not.toBe(unpinned.id);
  });

  it('changes when sourceRevision changes', () => {
    const a = runIdentity(['tests/a.test.ts'], ['R1'], 'rev-a');
    const b = runIdentity(['tests/a.test.ts'], ['R1'], 'rev-b');
    expect(a.id).not.toBe(b.id);
    expect(a.revPinned).toBe(true);
    expect(b.revPinned).toBe(true);
  });

  it('dedupes and sorts files and rules so order/duplicates do not affect the id', () => {
    const a = runIdentity(['b.test.ts', 'a.test.ts', 'a.test.ts'], ['R2', 'R1', 'R1'], undefined);
    const b = runIdentity(['a.test.ts', 'b.test.ts'], ['R1', 'R2'], undefined);
    expect(a.id).toBe(b.id);
  });

  it('changes when scope files differ', () => {
    const a = runIdentity(['a.test.ts'], ['R1'], undefined);
    const b = runIdentity(['b.test.ts'], ['R1'], undefined);
    expect(a.id).not.toBe(b.id);
  });

  it('changes when selected rules differ', () => {
    const a = runIdentity(['a.test.ts'], ['R1'], undefined);
    const b = runIdentity(['a.test.ts'], ['R2'], undefined);
    expect(a.id).not.toBe(b.id);
  });

  it('relativizes absolute paths to cwd so the same repo-relative invocation is stable', () => {
    const abs = `${process.cwd()}/tests/a.test.ts`;
    const rel = runIdentity(['tests/a.test.ts'], ['R1'], undefined);
    const absRes = runIdentity([abs], ['R1'], undefined);
    expect(absRes.id).toBe(rel.id);
  });

  it('handles empty inputs', () => {
    const result = runIdentity([], [], undefined);
    expect(result.id).toMatch(/^run:[0-9a-f]{16}$/);
    expect(result.revPinned).toBe(false);
    // deterministic even when empty
    expect(runIdentity([], [], undefined).id).toBe(result.id);
  });

  it('treats distinct file sets with same string content after dedupe as identical', () => {
    const a = runIdentity(['x.test.ts', 'x.test.ts'], ['R1'], undefined);
    const b = runIdentity(['x.test.ts'], ['R1'], undefined);
    expect(a.id).toBe(b.id);
  });
});
