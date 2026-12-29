/**
 * P5.3 — shared adapter conformance suite (roadmap §5.5, §5.9, §5.3).
 *
 * One declaration-driven suite for every registered adapter: the declarations
 * live in ./shared (five-state vocabulary, supported by probes), and this file
 * runs the associated checks. No per-adapter bespoke copies.
 */

import { createBuiltInAdapterRegistry } from '../../src/application/composition';

/** The shipped built-in adapters, composed explicitly (no module-global default). */
const adapterRegistry = createBuiltInAdapterRegistry();
import { AnalysisStatus, Completeness } from '../../src/core/analysis';
import { RuleResult } from '../../src/core/result';
import {
  ADAPTER_DECLARATIONS,
  CAPABILITIES,
  CAPABILITY_STATES,
  auditProbe,
  capabilityViolations,
  collectProbe,
  createConformanceRuleRegistry,
  evaluateUnitRules,
  explicitNonPassSignals,
  probeSourceExists,
} from './shared';
import type { AdapterDeclaration } from './shared';

const ruleRegistry = createConformanceRuleRegistry();

jest.setTimeout(120_000);

function adapterFor(adapterId: string) {
  const adapter = adapterRegistry.get(adapterId);
  if (adapter === undefined) throw new Error(`adapter not registered: ${adapterId}`);
  return adapter;
}

describe('P5.3 shared conformance — declaration completeness (roadmap §5.3, §5.5)', () => {
  it('declares every registered adapter and no unregistered adapter', () => {
    const registered = adapterRegistry
      .list()
      .map((a) => a.id)
      .sort();
    const declared = ADAPTER_DECLARATIONS.map((d) => d.adapterId).sort();
    expect(declared).toEqual(registered);
  });

  it('every declaration covers every capability with a valid 5-state vocabulary entry', () => {
    for (const decl of ADAPTER_DECLARATIONS) {
      expect(Object.keys(decl.capabilities).sort()).toEqual([...CAPABILITIES].sort());
      for (const capability of CAPABILITIES) {
        const entry = decl.capabilities[capability];
        expect(CAPABILITY_STATES).toContain(entry.state);
        // Every declaration carries a note (justification / limitation).
        expect(entry.note.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it('supported/partial declarations carry at least one probe; probe sources exist unless declared missing', () => {
    for (const decl of ADAPTER_DECLARATIONS) {
      for (const capability of CAPABILITIES) {
        const entry = decl.capabilities[capability];
        if (entry.state === 'supported' || entry.state === 'partial') {
          expect(entry.probes.length).toBeGreaterThan(0);
        }
        for (const probe of entry.probes) {
          // Deliberate missing-file probes declare expectMissingSource; every
          // other source (including malformed-source probes) must exist on disk.
          expect(probeSourceExists(probe.source)).toBe(probe.expectMissingSource !== true);
        }
      }
    }
  });

  it('declarations are backed by probe expectations (no probe-less supported/partial claim)', () => {
    for (const decl of ADAPTER_DECLARATIONS) {
      for (const capability of CAPABILITIES) {
        const entry = decl.capabilities[capability];
        if (entry.state !== 'supported' && entry.state !== 'partial') continue;
        const hasExpectation = entry.probes.some(
          (p) =>
            p.expectStatus !== undefined ||
            p.expectCompleteness !== undefined ||
            p.expectDeclarations !== undefined ||
            p.expectExplicitGap === true ||
            p.expectCoverage !== undefined ||
            p.expectMockSignal === true ||
            p.expectUnavailableMutation === true ||
            p.expectAbsentEvidence !== undefined,
        );
        expect(hasExpectation).toBe(true);
      }
    }
  });
});

describe('P5.3 shared conformance — explicit non-pass helper controls', () => {
  it('negative control: a complete established assertion has no gap signals', () => {
    const decl = ADAPTER_DECLARATIONS.find((d) => d.adapterId === 'typescript-jest-adapter') as AdapterDeclaration;
    const probe = decl.capabilities['assertion-collection'].probes[0];
    const out = collectProbe(adapterFor('typescript-jest-adapter'), probe);
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(out.analysis.completeness).toBe(Completeness.COMPLETE);
    expect(explicitNonPassSignals(out)).toEqual([]);
  });

  it('positive control: unsupported syntax produces at least one explicit non-pass signal', () => {
    const decl = ADAPTER_DECLARATIONS.find((d) => d.adapterId === 'typescript-jest-adapter') as AdapterDeclaration;
    const probe = decl.capabilities['unsupported-syntax'].probes[0];
    const out = collectProbe(adapterFor('typescript-jest-adapter'), probe);
    expect(explicitNonPassSignals(out).length).toBeGreaterThan(0);
    const ctInt001 = evaluateUnitRules(ruleRegistry, out).find((v) => v.ruleId === 'CT-INT-001');
    expect(ctInt001).toBeDefined();
    const results = [ctInt001?.subject.finding, ...(ctInt001?.tests ?? []).map((t) => t.finding)].filter(
      (f) => f !== null && f !== undefined,
    );
    expect(results.length).toBeGreaterThan(0);
    for (const f of results) expect(f?.result).not.toBe(RuleResult.PASS);
  });
});

for (const decl of ADAPTER_DECLARATIONS) {
  const adapter = adapterFor(decl.adapterId);

  describe(`P5.3 shared conformance — ${decl.adapterId}`, () => {
    for (const capability of CAPABILITIES) {
      const entry = decl.capabilities[capability];

      if (entry.probes.length === 0) {
        describe(`${capability} — declared ${entry.state}`, () => {
          it('is declared without probes only for a non-supported state, with a non-empty reason', () => {
            expect(['unsupported', 'not-applicable', 'unverified']).toContain(entry.state);
            expect(entry.note.trim().length).toBeGreaterThan(0);
          });
        });
        continue;
      }

      describe(`${capability} — declared ${entry.state}`, () => {
        for (const probe of entry.probes) {
          it(`${probe.label}: satisfies declared capability invariants`, () => {
            const audit = auditProbe(adapter, probe);
            expect(capabilityViolations(adapter, capability, entry, audit)).toEqual([]);
          });
        }
      });
    }
  });
}
