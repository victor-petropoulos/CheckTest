import { BOUNDARY_RULES, EXCEPTION_REGISTER, validateDependency } from '../../src/architecture/dependency-rules';
import type { DependencyEdge } from '../../src/architecture/dependency-rules';

describe('validateDependency', () => {
  it('reports a forbidden edge with a message identifying the offending from/to and kind', () => {
    const edge: DependencyEdge = {
      from: 'src/core/foo.ts',
      to: 'src/adapters/python/bar.ts',
      kind: 'runtime',
    };

    const violations = validateDependency(edge, BOUNDARY_RULES);

    expect(violations.length).toBeGreaterThan(0);
    expect(violations[0]).toContain('src/core/foo.ts');
    expect(violations[0]).toContain('src/adapters/python/bar.ts');
    expect(violations[0]).toContain('[runtime]');
    expect(violations[0]).toBe(
      'src/core/foo.ts -> src/adapters/python/bar.ts [runtime]: layer core must not depend on adapters.python',
    );
  });

  it('returns empty violations for an allowed inter-layer edge', () => {
    const edge: DependencyEdge = {
      from: 'src/reporters/foo.ts',
      to: 'src/core/bar.ts',
      kind: 'runtime',
    };

    expect(validateDependency(edge, BOUNDARY_RULES)).toEqual([]);
  });

  it('returns no violation for E-04 exception edge (exact source/target, type-only)', () => {
    const e04 = EXCEPTION_REGISTER.find((entry) => entry.id === 'E-04');
    expect(e04).toBeDefined();

    const edge: DependencyEdge = {
      from: e04!.source,
      to: e04!.target,
      kind: 'type-only',
    };

    // Sanity: this edge would otherwise be forbidden (core -> policy).
    expect(edge.from).toBe('src/core/config.ts');
    expect(edge.to).toBe('src/policy/types.ts');

    expect(validateDependency(edge, BOUNDARY_RULES)).toEqual([]);
  });

  it('returns no violation for E-05 exception edge (exact source/target, runtime)', () => {
    const e05 = EXCEPTION_REGISTER.find((entry) => entry.id === 'E-05');
    expect(e05).toBeDefined();

    const edge: DependencyEdge = {
      from: e05!.source,
      to: e05!.target,
      kind: 'runtime',
    };

    // Sanity: this edge would otherwise be forbidden (core -> policy).
    expect(edge.from).toBe('src/core/config.ts');
    expect(edge.to).toBe('src/policy/config.ts');

    expect(validateDependency(edge, BOUNDARY_RULES)).toEqual([]);
  });

  it('reports kind as type-only in the violation message', () => {
    const edge: DependencyEdge = {
      from: 'src/core/foo.ts',
      to: 'src/rules/bar.ts',
      kind: 'type-only',
    };

    const violations = validateDependency(edge, BOUNDARY_RULES);

    expect(violations).toEqual([
      'src/core/foo.ts -> src/rules/bar.ts [type-only]: layer core must not depend on rules',
    ]);
  });

  it('reports kind as runtime in the violation message', () => {
    const edge: DependencyEdge = {
      from: 'src/core/foo.ts',
      to: 'src/rules/bar.ts',
      kind: 'runtime',
    };

    const violations = validateDependency(edge, BOUNDARY_RULES);

    expect(violations).toEqual(['src/core/foo.ts -> src/rules/bar.ts [runtime]: layer core must not depend on rules']);
  });

  it('reports kind as re-export in the violation message', () => {
    const edge: DependencyEdge = {
      from: 'src/core/foo.ts',
      to: 'src/rules/bar.ts',
      kind: 're-export',
    };

    const violations = validateDependency(edge, BOUNDARY_RULES);

    expect(violations).toEqual([
      'src/core/foo.ts -> src/rules/bar.ts [re-export]: layer core must not depend on rules',
    ]);
  });
});
