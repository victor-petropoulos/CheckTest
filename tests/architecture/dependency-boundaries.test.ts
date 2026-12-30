import { checkArchitectureBoundaries, EXCEPTION_REGISTER } from '../../src/architecture/dependency-rules';

describe('architecture dependency boundaries (WP-07)', () => {
  it('reports zero unregistered violations on the current src/ graph', () => {
    const result = checkArchitectureBoundaries();

    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.violationEdges).toEqual([]);
    expect(result.checkedEdges).toBeGreaterThan(0);
  });

  it('keeps E-04 and E-05 as registered exceptions (not reported as violations)', () => {
    const result = checkArchitectureBoundaries();

    const exceptedKeys = result.exceptedEdges.map((edge) => `${edge.from}|${edge.to}|${edge.kind}`).sort();
    expect(exceptedKeys).toEqual([
      'src/core/config.ts|src/policy/config.ts|runtime',
      'src/core/config.ts|src/policy/types.ts|type-only',
    ]);

    const registered = EXCEPTION_REGISTER.map(
      (entry) => `${entry.id}|${entry.source}|${entry.target}|${entry.kind}`,
    ).sort();
    expect(registered).toEqual([
      'E-04|src/core/config.ts|src/policy/types.ts|type-only',
      'E-05|src/core/config.ts|src/policy/config.ts|runtime',
    ]);

    // Excepted edges must not also appear as unregistered violations.
    const violationKeys = new Set(result.violationEdges.map((edge) => `${edge.from}|${edge.to}|${edge.kind}`));
    for (const edge of result.exceptedEdges) {
      expect(violationKeys.has(`${edge.from}|${edge.to}|${edge.kind}`)).toBe(false);
    }
  });

  it('reports no violations beyond the registered exception set (fails on any new unclassified edge)', () => {
    const result = checkArchitectureBoundaries();

    // The only edges allowed to bypass boundary rules are the registered exceptions.
    expect(result.violationEdges).toHaveLength(0);
    expect(result.violations).toHaveLength(0);
    // Sanity: the exception register is exactly the two known legacy edges.
    expect(result.exceptedEdges).toHaveLength(EXCEPTION_REGISTER.length);
  });

  it('is deterministic: two consecutive runs produce identical violation sets', () => {
    const first = checkArchitectureBoundaries();
    const second = checkArchitectureBoundaries();

    expect(second).toEqual(first);
    expect(second.violationEdges).toEqual(first.violationEdges);
    expect(second.exceptedEdges).toEqual(first.exceptedEdges);
    expect(second.violations).toEqual(first.violations);
    expect(second.checkedEdges).toBe(first.checkedEdges);
    expect(second.ok).toBe(first.ok);
  });
});
