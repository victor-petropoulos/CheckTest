/**
 * WP6 task 4 — Python conformance suite for the frozen WP5 fixture catalog.
 *
 * Amendment A-WP6-1 (plan .opencode/plans/2026-11-20-wp6-conformance-harness.md:113-115):
 * GROUP A asserts ONLY harness-independent §B/§D invariants (shape, identity,
 * dispatch, evidence field-shape, §D 6-field diagnostic shape, NOT_APPLICABLE
 * paths). GROUP B keeps the full sidecar-diff OBSERVATION table written to
 * scratch (A-WP6-1) and — per roadmap §5 F0.2 / plan
 * docs/superpowers/plans/2026-12-09-phase0-remainder-v24.md task 2 — additionally
 * ASSERTS the designated must-match fields (verdict + availability/collection-
 * status) on the already-computed runFixture values. Legitimate differences
 * (CF-PARAM-002 verdicts) are pinned explicitly with reason + decisionRef, never
 * weakened. CF-INCOMP-001 was ruled a SIDEcar amendment, not a collector
 * regression (owner ruling 2026-12-09): its sidecar expectation now pins python
 * CT-INT-004 INDETERMINATE + the 'unresolved call' diagnostic reason (recorded
 * in the sidecar knownLimitations), so it joins the must-match list. No src
 * change, no fixture edit.
 *
 * Ruling D-WP6-1 (plan :117-119): declaredType is passed explicitly as
 * TestType.UNIT — the frozen sidecars pin no declaredType and the UNKNOWN
 * default aborts every int-rule verdict as INDETERMINATE (src/core/evaluation.ts).
 *
 * Closure-evidence tests pin the OBSERVED python behavior behind the capability
 * matrix NOT_VERIFIED items (docs/adapter-capability-matrix.md:41-50): the
 * `def` declaration token, helper-name absence (CF-HELPER-001), parametrize
 * non-expansion (CF-PARAM-001), class-based unittest attribution (CF-NEST-001),
 * and the @given reason strings (CF-UNSUP-001). They assert adapter behavior,
 * never sidecar verdicts.
 */

import { createRequire } from 'module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { basename, join } from 'path';

import { TestType } from '../../src/core/analysis';
import type { AnalysisOutput } from '../../src/core/analysis';
import { Availability, CollectionStatus, Provenance } from '../../src/core/evidence';
import type { EvidenceRecord } from '../../src/core/evidence';
import { createBuiltInAdapterRegistry } from '../../src/application/composition';

/** The shipped built-in adapters, composed explicitly (no module-global default). */
const adapterRegistry = createBuiltInAdapterRegistry();
import { collectAnalysis } from '../../src/adapters/python/collector';
import { evaluateTests } from '../../src/core/evaluation';
import { CT_INT_003 } from '../../src/rules/ct-int-003';
import { loadFixture, mergeExpected, runFixture } from './harness';
import type { ConformanceResult } from './harness';

jest.setTimeout(120_000);

/** The 15 python-capable fixtures: all except CF-COV-001/CF-MUT-001 (TS-only by twin policy). */
const PY_FIXTURE_IDS = [
  'CF-DISC-001',
  'CF-ASSERT-001',
  'CF-ASSERT-002',
  'CF-ASSERT-003',
  'CF-COND-001',
  'CF-HELPER-001',
  'CF-SETUP-001',
  'CF-NEST-001',
  'CF-PARAM-001',
  'CF-PARAM-002',
  'CF-UNSUP-001',
  'CF-INCOMP-001',
  'CF-NORULE-001',
  'CF-INT-006',
  'CF-DET-001',
  'CF-EXC-001',
] as const;

/** WP3 task 7 fixtures covering the three newly registered rules. */
const NEW_RULE_FIXTURE_IDS = ['CF-INT-006', 'CF-DET-001', 'CF-EXC-001'] as const;

const NOT_APPLICABLE_IDS = ['CF-COV-001', 'CF-MUT-001'] as const;

/** Ruling D-WP6-1: sidecar framework lines expect concrete-type verdicts → UNIT. */
const UNIT_OPTIONS = { declaredType: TestType.UNIT };
const PY_ADAPTER_ID = 'python-pytest-adapter'; // src/adapters/python/support.ts:24
/** §D step 4 / README: the eight conformance-evaluated rules only (ALLOWED_RULE_IDS). */
const ALLOWED_RULE_IDS = new Set([
  'CT-INT-001',
  'CT-INT-003',
  'CT-INT-004',
  'CT-INT-006',
  'CT-DET-001',
  'CT-EXC-001',
  'CT-COV-001',
  'CT-MUT-001',
]);
/** §B cat 6 (schemas/checktest-report.schema.json:290): required per-record fields. */
const REQUIRED_AC_FIELDS = [
  'value',
  'availability',
  'provenance',
  'source',
  'collector_version',
  'scope',
  'coverage',
] as const;
const TIME_KEY = /time|date|timestamp/i;

const OBS_DIR = join(__dirname, '..', '..', '.opencode', 'scratch', 'checktest-foundation-initiative');
const OBS_PATH = join(OBS_DIR, 'wp6-observation-python.md');

/** Direct collectAnalysis through the registered python adapter (harness-independent §B path). */
function collectDirect(fixtureId: string): AnalysisOutput {
  const source = loadFixture(fixtureId).sources.python;
  if (source === undefined) throw new Error(`${fixtureId}: no python source in catalog`);
  const adapter = adapterRegistry.get(PY_ADAPTER_ID);
  if (adapter === undefined) throw new Error(`adapter not registered: ${PY_ADAPTER_ID}`);
  return adapter.collectAnalysis(source, UNIT_OPTIONS);
}

/** Comparable shape of one collection: ids + evidence-key maps (no values). */
function collectionShape(a: AnalysisOutput): { ids: string[]; fileKeys: string[]; perTestKeys: string[][] } {
  const tests = a.tests ?? [];
  return {
    ids: tests.map((t) => t.test.id),
    fileKeys: Object.keys(a.evidence),
    perTestKeys: tests.map((t) => Object.keys(t.evidence)),
  };
}

const idsOf = (a: AnalysisOutput): string[] => (a.tests ?? []).map((t) => t.test.id);

/**
 * Probe the native tree-sitter substrate on CF-DISC-001 (matrix-1 evidence).
 * Returns the observed rootNode label and the ids collected through the probe;
 * when tree-sitter is not installed the collector's earned python3-ast fallback
 * answers and the default run's ids are returned (the forced-fallback test
 * above already pins that substrate's output).
 */
function probeNativeSubstrate(source: string): { nativeRoot: string; collectedIds: string[] } {
  const req = createRequire(join(__dirname, '..', '..', 'src', 'adapters', 'python', 'collector.ts'));
  interface MinimalParser {
    setLanguage(lang: unknown): void;
    parse(src: string): { rootNode?: { type: string } };
  }
  let nativeRoot = 'tree-sitter-absent';
  try {
    const real = req('tree-sitter') as { Parser?: new () => MinimalParser; Tree?: { prototype: object } };
    const python = req('tree-sitter-python');
    const Inner = real.Parser ?? (real as unknown as new () => MinimalParser);
    class Wrapped implements MinimalParser {
      private inner: MinimalParser | null = null;
      setLanguage(lang: unknown): void {
        this.inner = new Inner();
        this.inner.setLanguage(lang);
      }
      parse(src: string): { rootNode?: { type: string } } {
        const tree = this.inner!.parse(src);
        nativeRoot = tree.rootNode?.type ?? 'undefined';
        return tree;
      }
    }
    const collected = collectAnalysis(source, {
      ...UNIT_OPTIONS,
      substrateProbe: {
        require: (id: string) => (id === 'tree-sitter' ? { Parser: Wrapped, Tree: real.Tree } : req(id)),
        python3: process.env.PYTHON3 ?? undefined,
      },
    });
    void python;
    return { nativeRoot, collectedIds: idsOf(collected) };
  } catch {
    // tree-sitter not installed in this workspace: the earned python3-ast
    // fallback is the substrate (collector.ts:340-353).
    return { nativeRoot, collectedIds: idsOf(analyses.get('CF-DISC-001')!) };
  }
}

/* ---- shared runs (top-level beforeAll: every test below reads these) ---- */

let unitResults: Map<string, ConformanceResult>;
let analyses: Map<string, AnalysisOutput>;

beforeAll(() => {
  unitResults = new Map(PY_FIXTURE_IDS.map((id) => [id, runFixture(id, 'python', UNIT_OPTIONS)]));
  analyses = new Map(PY_FIXTURE_IDS.map((id) => [id, collectDirect(id)]));
});

/* ================= GROUP A — §B/§D invariants (must be GREEN) ================= */

describe('GROUP A: harness-independent conformance invariants (python)', () => {
  describe('§B cat 1 / adapter dispatch — every fixture collects through the extension layer', () => {
    it('CF-DISC-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-DISC-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-ASSERT-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-ASSERT-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-ASSERT-002: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-ASSERT-002')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-ASSERT-003: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-ASSERT-003')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-COND-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-COND-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-HELPER-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-HELPER-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-SETUP-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-SETUP-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-NEST-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-NEST-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-PARAM-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-PARAM-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-PARAM-002: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-PARAM-002')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-UNSUP-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-UNSUP-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-INCOMP-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-INCOMP-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
    it('CF-NORULE-001: status PASS|FAIL, adapter python-pytest-adapter, decidedBy extension', () => {
      const r = unitResults.get('CF-NORULE-001')!;
      expect(['PASS', 'FAIL']).toContain(r.status);
      expect(r.adapterId).toBe(PY_ADAPTER_ID);
      expect(r.decidedBy).toBe('extension');
      // Harness scopes manifest state to the fixture directory (harness.ts:13-16;
      // collectFixture manifestExists at harness.ts:171-176): no package.json
      // inside a fixture dir, so resolveAdapter's manifest layer finds no
      // candidate (src/adapters/registry.ts:81) and the extension layer decides.
    });
  });

  describe('§B cat 2 — identity shape, declaration order, repeat-call stability', () => {
    it('CF-DISC-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-DISC-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-DISC-001')!).ids;
      // Straight-line aggregates: each per-'CF-DISC-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-DISC-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-DISC-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-ASSERT-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-ASSERT-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-ASSERT-001')!).ids;
      // Straight-line aggregates: each per-'CF-ASSERT-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-ASSERT-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-ASSERT-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-ASSERT-002: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-ASSERT-002').sources.python!;
      const ids = collectionShape(analyses.get('CF-ASSERT-002')!).ids;
      // Straight-line aggregates: each per-'CF-ASSERT-002' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-ASSERT-002' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-ASSERT-002')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-ASSERT-003: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-ASSERT-003').sources.python!;
      const ids = collectionShape(analyses.get('CF-ASSERT-003')!).ids;
      // Straight-line aggregates: each per-'CF-ASSERT-003' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-ASSERT-003' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-ASSERT-003')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-COND-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-COND-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-COND-001')!).ids;
      // Straight-line aggregates: each per-'CF-COND-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-COND-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-COND-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-HELPER-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-HELPER-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-HELPER-001')!).ids;
      // Straight-line aggregates: each per-'CF-HELPER-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-HELPER-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-HELPER-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-SETUP-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-SETUP-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-SETUP-001')!).ids;
      // Straight-line aggregates: each per-'CF-SETUP-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-SETUP-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-SETUP-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-NEST-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-NEST-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-NEST-001')!).ids;
      // Straight-line aggregates: each per-'CF-NEST-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-NEST-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-NEST-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-PARAM-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-PARAM-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-PARAM-001')!).ids;
      // Straight-line aggregates: each per-'CF-PARAM-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-PARAM-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-PARAM-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-PARAM-002: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-PARAM-002').sources.python!;
      const ids = collectionShape(analyses.get('CF-PARAM-002')!).ids;
      // Straight-line aggregates: each per-'CF-PARAM-002' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-PARAM-002' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-PARAM-002')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-UNSUP-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-UNSUP-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-UNSUP-001')!).ids;
      // Straight-line aggregates: each per-'CF-UNSUP-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-UNSUP-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-UNSUP-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-INCOMP-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-INCOMP-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-INCOMP-001')!).ids;
      // Straight-line aggregates: each per-'CF-INCOMP-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-INCOMP-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-INCOMP-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });
    it('CF-NORULE-001: ids match <file>#<declaration>@<line>:<index>, declaration def, ascending, unique', () => {
      const source = loadFixture('CF-NORULE-001').sources.python!;
      const ids = collectionShape(analyses.get('CF-NORULE-001')!).ids;
      // Straight-line aggregates: each per-'CF-NORULE-001' check below is the same check
      // the former loop made, executed directly in the test body.
      const parsed = ids.map((testId) => /^(.+)#([^#@]+)@(\d+):(\d+)$/.exec(testId));
      expect(parsed.every((m) => m !== null)).toBe(true);
      expect(parsed.every((m) => m !== null && m[1].endsWith(basename(source)))).toBe(true); // <file> = the fixture source
      expect(parsed.every((m) => m !== null && m[2].length > 0)).toBe(true); // declaration token non-empty
      // Python 'CF-NORULE-001' shape is <file>#<name>@<line>:<index> (collector.ts:1081):
      // the middle token is the test NAME (test_ prefix — isTestFunction
      // collector.ts:359-363, AST_SCRIPT collector.ts:179); the TestIdentity
      // declaration field ('def', collector.ts:1084) is pinned below.
      expect(parsed.every((m) => m !== null && m[2].startsWith('test_'))).toBe(true);
      expect((analyses.get('CF-NORULE-001')!.tests ?? []).every((t) => t.test.declaration === 'def')).toBe(true);
      const lines = parsed.map((m) => (m === null ? Number.NaN : Number(m[3])));
      expect(lines.every((line, i) => i === 0 || line >= lines[i - 1])).toBe(true); // declaration order preserved
      expect(parsed.every((m) => m !== null && Number(m[4]) >= 0)).toBe(true); // same-line index
      expect(new Set(ids).size).toBe(ids.length); // deterministic, collision-free
    });

    it('CF-DISC-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-DISC-001');
      const b = collectDirect('CF-DISC-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-ASSERT-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-ASSERT-001');
      const b = collectDirect('CF-ASSERT-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-ASSERT-002: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-ASSERT-002');
      const b = collectDirect('CF-ASSERT-002');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-ASSERT-003: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-ASSERT-003');
      const b = collectDirect('CF-ASSERT-003');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-COND-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-COND-001');
      const b = collectDirect('CF-COND-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-HELPER-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-HELPER-001');
      const b = collectDirect('CF-HELPER-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-SETUP-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-SETUP-001');
      const b = collectDirect('CF-SETUP-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-NEST-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-NEST-001');
      const b = collectDirect('CF-NEST-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-PARAM-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-PARAM-001');
      const b = collectDirect('CF-PARAM-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-PARAM-002: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-PARAM-002');
      const b = collectDirect('CF-PARAM-002');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-UNSUP-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-UNSUP-001');
      const b = collectDirect('CF-UNSUP-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-INCOMP-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-INCOMP-001');
      const b = collectDirect('CF-INCOMP-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
    it('CF-NORULE-001: two collects produce identical ids and evidence keys', () => {
      const a = collectDirect('CF-NORULE-001');
      const b = collectDirect('CF-NORULE-001');
      expect(collectionShape(b)).toEqual(collectionShape(a));
    });
  });

  describe('§B cat 6 — evidence field-shape, constants, enums', () => {
    it('CF-DISC-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-DISC-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-ASSERT-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-ASSERT-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-ASSERT-002: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-ASSERT-002')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-ASSERT-003: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-ASSERT-003')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-COND-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-COND-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-HELPER-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-HELPER-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-SETUP-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-SETUP-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-NEST-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-NEST-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-PARAM-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-PARAM-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-PARAM-002: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-PARAM-002')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-UNSUP-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-UNSUP-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-INCOMP-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-INCOMP-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });
    it('CF-NORULE-001: every per-test assertion_count record carries the required field set', () => {
      // Straight-line aggregates: every per-test record is defined and carries
      // the required field set, constants and enum values (each former
      // per-record check preserved as an aggregate over the same records).
      const acs = (analyses.get('CF-NORULE-001')!.tests ?? []).map((t) => t.evidence['assertion_count']);
      expect(acs.every((ac) => ac !== undefined)).toBe(true);
      expect(acs.every((ac) => REQUIRED_AC_FIELDS.every((field) => field in ac!))).toBe(true);
      expect(acs.every((ac) => ac!.source === PY_ADAPTER_ID)).toBe(true);
      expect(acs.every((ac) => ac!.collector_version === '0.1.0')).toBe(true);
      expect(acs.every((ac) => Object.values(Availability).includes(ac!.availability))).toBe(true);
      expect(acs.every((ac) => Object.values(Provenance).includes(ac!.provenance))).toBe(true);
      expect(acs.every((ac) => Object.values(CollectionStatus).includes(ac!.coverage.status))).toBe(true);
    });

    it('evidence field-shape checks are non-vacuous (at least one assertion_count record seen)', () => {
      let records = 0;
      for (const a of analyses.values())
        for (const t of a.tests ?? []) if (t.evidence['assertion_count'] !== undefined) records++;
      expect(records).toBeGreaterThan(0);
    });
  });

  describe('§B cat 6 — no timestamps anywhere in envelope/evidence', () => {
    it('no key matching /time|date|timestamp/i in any analysis output or runFixture actual', () => {
      const offending: string[] = [];
      const walk = (value: unknown, path: string): void => {
        if (Array.isArray(value)) {
          value.forEach((v, i) => walk(v, `${path}[${i}]`));
          return;
        }
        if (value !== null && typeof value === 'object') {
          for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            const here = `${path}.${k}`;
            if (TIME_KEY.test(k)) offending.push(here);
            walk(v, here);
          }
        }
      };
      // Scope: the evidence maps (file-level + per-declaration, nested fields
      // included) and the runFixture `actual` envelope. AnalysisOutput.capabilities
      // is deliberately NOT walked: its keys are named collector capabilities
      // (`runtime_execution`, src/core/analysis.ts:66-70; emitted at
      // src/adapters/python/collector.ts:559-572, runtime_execution at :570)
      // whose names coincidentally match /time/i.
      for (const [id, a] of analyses) {
        walk(a.evidence, `${id}.evidence`);
        for (const [i, t] of (a.tests ?? []).entries()) walk(t.evidence, `${id}.tests[${i}].evidence`);
      }
      for (const [id, r] of unitResults) walk(r.actual, `${id}.actual`);
      expect(offending).toEqual([]);
    });
  });

  describe('§D step 7 — six-field failure diagnostic shape', () => {
    it('CF-ASSERT-001 with default options (declaredType absent) fails; every mismatch has exactly the six fields', () => {
      const r = runFixture('CF-ASSERT-001', 'python');
      expect(r.mismatches.length).toBeGreaterThan(0);
      // Straight-line aggregates (each per-mismatch check preserved): every
      // mismatch carries exactly the six fields and a non-empty string reason.
      const keySets = r.mismatches.map((m) => Object.keys(m).sort());
      expect(keySets.every((ks) => ks.length === 6)).toBe(true);
      expect(keySets.every((ks) => ks.join('|') === 'actual|adapter|diagnostics|evidence|expected|fixture')).toBe(true);
      expect(r.mismatches.every((m) => typeof m.diagnostics.reason === 'string')).toBe(true);
      expect(r.mismatches.every((m) => m.diagnostics.reason.length > 0)).toBe(true);
    });
  });

  describe('§D NOT_APPLICABLE paths', () => {
    it('CF-COV-001: python is NOT_APPLICABLE with zero mismatches', () => {
      const r = runFixture('CF-COV-001', 'python');
      expect(r.status).toBe('NOT_APPLICABLE');
      expect(r.mismatches).toEqual([]);
      expect(r.adapterId).toBeNull();
      expect(typeof r.reason).toBe('string');
      expect(r.reason!.length).toBeGreaterThan(0);
    });
    it('CF-MUT-001: python is NOT_APPLICABLE with zero mismatches', () => {
      const r = runFixture('CF-MUT-001', 'python');
      expect(r.status).toBe('NOT_APPLICABLE');
      expect(r.mismatches).toEqual([]);
      expect(r.adapterId).toBeNull();
      expect(typeof r.reason).toBe('string');
      expect(r.reason!.length).toBeGreaterThan(0);
    });
  });

  describe('§B cat 12 — no new rules', () => {
    it('rule ids in actual findings are a subset of the eight conformance-evaluated rules', () => {
      const seen = new Set<string>();
      for (const r of unitResults.values()) for (const f of r.actual.findings) seen.add(f.rule_id);
      expect(seen.size).toBeGreaterThan(0); // non-vacuous: findings were produced
      expect([...seen].filter((id) => !ALLOWED_RULE_IDS.has(id))).toEqual([]);
    });
  });
});

/* ============ NOT_VERIFIED closure evidence (capability matrix items) ============ */

describe('NOT_VERIFIED closure evidence — observed python behavior (matrix rows 1/3/4)', () => {
  describe('matrix 1 — python declaration token (def test_ discovery)', () => {
    it('CF-DISC-001: ids are <file>#test_first@1:0 and <file>#test_second@4:0, declaration def', () => {
      const source = loadFixture('CF-DISC-001').sources.python!;
      const ids = idsOf(analyses.get('CF-DISC-001')!);
      expect(ids).toEqual([`${source}#test_first@1:0`, `${source}#test_second@4:0`]);
      // Straight-line aggregates (each per-test check preserved).
      const declarations = (analyses.get('CF-DISC-001')!.tests ?? []).map((t) => t.test.declaration);
      const names = (analyses.get('CF-DISC-001')!.tests ?? []).map((t) => t.test.name);
      expect(declarations.every((d) => d === 'def')).toBe(true);
      expect(names.every((n) => n.startsWith('test_'))).toBe(true);
    });

    it('token is substrate-independent: forced python3-ast fallback yields the same ids', () => {
      const source = loadFixture('CF-DISC-001').sources.python!;
      const req = createRequire(join(__dirname, '..', '..', 'src', 'adapters', 'python', 'collector.ts'));
      const forced = collectAnalysis(source, {
        ...UNIT_OPTIONS,
        substrateProbe: {
          require: (id: string) => {
            if (id === 'tree-sitter') throw new Error('forced fallback probe');
            return req(id);
          },
        },
      });
      expect(idsOf(forced)).toEqual(idsOf(analyses.get('CF-DISC-001')!));
    });

    it('substrate in THIS runner: native tree-sitter rootNode observed (or recorded absent)', () => {
      const source = loadFixture('CF-DISC-001').sources.python!;
      const defaultIds = idsOf(analyses.get('CF-DISC-001')!);
      const probe = probeNativeSubstrate(source);
      // Whatever substrate answered, discovery must equal the default run.
      expect(probe.collectedIds).toEqual(defaultIds);
      // The fallback branch's structural pin (CF-DISC-001 declares 2 tests).
      expect(defaultIds).toHaveLength(2);
      // Evidence line for the checkpoint (jest prints console output verbatim).
      console.info(`[wp6-substrate] CF-DISC-001 nativeRoot=${probe.nativeRoot}`);
    });
  });

  // F0.3 task 3 (roadmap-v24-revision): python3-ast fallback documented limit —
  // limitations.md:735 "the stdlib-ast fallback omits the unestablished_assertions/
  // candidate fields (flattens nesting), so CT-INT-003 is INDETERMINATE on that
  // substrate (required evidence absent)". Confirmed still true at HEAD 2cf58f3
  // (probe evidence: .opencode/scratch/roadmap-v24-revision/t3-probe.ts P4).
  describe('F0.3 — python3-ast fallback emits no UA signal (limitations.md:735)', () => {
    it('forced fallback: no unestablished_assertions field; CT-INT-003 INDETERMINATE with absent-evidence reason', () => {
      // CLI-spawn CANNOT force the fallback: main(argv) forwards no adapter options
      // (src/cli.ts:923) and src exposes no substrate env/flag seam (the only
      // process.env read in src is CHECKTEST_LOG_DIR, src/runlog.ts:77). The
      // sanctioned injection point is the programmatic substrateProbe seam
      // (collector.ts:549-566), the same pattern as the token-independence test above.
      const dir = mkdtempSync(join(tmpdir(), 'ct-f03-fallback-'));
      const py = join(dir, 'sample.py');
      writeFileSync(py, 'def test_loop_non_empty():\n    for x in [1, 2, 3]:\n        assert x > 0\n', 'utf8');
      const analysis = collectAnalysis(py, {
        ...UNIT_OPTIONS,
        substrateProbe: {
          require: (id: string) => {
            throw new Error(`simulated prebuild miss for ${id}`);
          },
        },
      });
      rmSync(dir, { recursive: true, force: true });
      expect(analysis.analysis.status).toBe('SUCCESS');
      expect(analysis.analysis.completeness).toBe('COMPLETE');
      // The stdlib-ast substrate flattens nesting: the loop assertion is counted,
      // but NO unestablished_assertions signal is emitted (the native substrate
      // would give count 1 + loop-candidate reason on this same fixture).
      const scopes = analysis.tests ?? [];
      expect(scopes.length).toBeGreaterThan(0);
      // Straight-line aggregates (each per-scope check preserved).
      expect(
        scopes.every(
          (scope) =>
            !Object.prototype.hasOwnProperty.call(scope.evidence['assertion_count'], 'unestablished_assertions'),
        ),
      ).toBe(true);
      // Required-evidence absence routes CT-INT-003 through unknown_evidence_policy
      // to INDETERMINATE with the reason present (never a silent PASS/FAIL).
      const evals = evaluateTests(CT_INT_003, analysis);
      expect(evals).toHaveLength(scopes.length);
      expect(evals.every((ev) => ev.finding?.result === 'INDETERMINATE')).toBe(true);
      expect(
        evals.every((ev) =>
          (ev.finding?.reason ?? '').includes("required evidence 'unestablished_assertion' is absent"),
        ),
      ).toBe(true);
    });
  });

  describe('matrix 3 — CF-HELPER-001 helper-name detection (actual: present)', () => {
    it('assert_valid() call is counted + classified; declaration_gap null', () => {
      const a = analyses.get('CF-HELPER-001')!;
      const tests = a.tests ?? [];
      expect(tests).toHaveLength(1);
      const ac = tests[0].evidence['assertion_count']!;
      // P2-17: value 2 (call + 1 body assert in assert_valid's body).
      expect(ac.value).toBe(2);
      expect(ac.availability).toBe(Availability.KNOWN);
      expect(ac.coverage.status).toBe(CollectionStatus.COMPLETE);
      expect(ac.unclassified_constructs).toEqual({
        count: 1,
        reasons: ['custom assertion helper call'],
      });
      expect(ac).not.toHaveProperty('unestablished_assertions');
      expect(ac.reason).toBeUndefined();
      expect(tests[0].declaration_gap).toBeNull();
      expect(a.subject.framework).toBe('pytest');
      // Python emitter now exists per owner ruling 2026-12-02 GAP-PY-1
      // count+classify (ts twin note kept: TS keeps its own out-of-scope helper
      // reason; cross-language difference is justified in the conformance sidecar).
    });
  });

  describe('matrix 3 — CF-PARAM-001 parametrize expansion (actual: additive Option B)', () => {
    it('single declaration test_parameterized@4:0, count 1, value 1, additive parametrize_case_count 2 (C4 ruling)', () => {
      const source = loadFixture('CF-PARAM-001').sources.python!;
      const a = analyses.get('CF-PARAM-001')!;
      expect(idsOf(a)).toEqual([`${source}#test_parameterized@4:0`]); // 1 declaration, NOT 2 expanded
      const ac = a.tests![0].evidence['assertion_count']!;
      expect(ac.value).toBe(1);
      expect(ac.availability).toBe(Availability.KNOWN);
      expect(ac.coverage.status).toBe(CollectionStatus.COMPLETE);
      expect(ac).not.toHaveProperty('unclassified_constructs');
      expect(JSON.stringify(a)).not.toContain('parameterized construct');
      // C4 Option B (owner ruling 2026-12-02): cases surface additively, no new identity.
      const acAny = ac as unknown as Record<string, unknown>;
      expect(acAny['parametrize_case_count']).toBe(2);
      expect(acAny['parametrize_cases']).toEqual([{ index: 0 }, { index: 1 }]);
    });
  });

  describe('matrix 1 — CF-NEST-001 unittest attribution (self.assert* NOT covered)', () => {
    it('class-based TestOuter: both tests attributed framework unittest; subject unittest', () => {
      const source = loadFixture('CF-NEST-001').sources.python!;
      const a = analyses.get('CF-NEST-001')!;
      expect(idsOf(a)).toEqual([`${source}#test_first_nested@2:0`, `${source}#test_second_nested@5:0`]);
      // Straight-line aggregates (each per-test check preserved).
      expect((a.tests ?? []).every((t) => t.test.framework === 'unittest')).toBe(true); // collector.ts:473-478 inClass -> unittest
      expect((a.tests ?? []).every((t) => t.framework === 'unittest')).toBe(true);
      expect((a.tests ?? []).every((t) => t.evidence['assertion_count']!.value === 1)).toBe(true);
      expect(a.subject.framework).toBe('unittest'); // collector.ts:1030-1032 hasUnittest
      // Matrix item "unittest self.assert* behavior": CF fixtures contain NO
      // self.assert* call anywhere (bodies use bare `assert`) — remains
      // NOT_VERIFIED; class-based grouping attribution is what this run shows.
    });
  });

  describe('matrix 4 — CF-UNSUP-001 @given reason strings + unsupported-form emission', () => {
    it('per-test/file-level @given reasons carry the canonical unsupported-form constant (B5 C-1)', () => {
      const a = analyses.get('CF-UNSUP-001')!;
      const t = a.tests![0];
      const ac = t.evidence['assertion_count']!;
      expect(ac.value).toBe(1);
      expect(ac.availability).toBe(Availability.KNOWN);
      expect(ac.coverage.status).toBe(CollectionStatus.PARTIAL);
      expect(ac.evidenceStrength).toBe('SYNTAX_OBSERVED');
      expect((ac as unknown as Record<string, unknown>)['property_based']).toBe(true);
      // B5 C-1 (Decisions #12): both reasons compose the canonical constant verbatim.
      expect(ac.reason).toBe('unsupported-form: hypothesis @given property-based count (not case-exhaustive)');
      const fileAc = a.evidence['assertion_count']!;
      expect(fileAc.reason).toBe(
        '1 hypothesis @given declaration(s): unsupported-form: property-based count (not case-exhaustive), so executability cannot be established statically',
      );
      expect(fileAc.coverage.status).toBe(CollectionStatus.PARTIAL);
      expect(a.analysis.completeness).toBe('INCOMPLETE');
      expect(ac).not.toHaveProperty('unclassified_constructs');
      // UNSUPPORTED_FORM_GAP='unsupported-form' (src/adapters/python/support.ts:53)
      // now reaches gapReason() at the @given emission sites (B5 C-1, Decisions #12).
      // Pin the observed fact: constant published verbatim, unsupported assertion
      // namespace wording still absent.
      expect(JSON.stringify(a)).toContain('unsupported-form');
      expect(JSON.stringify(a)).not.toContain("'assert' is not a supported assertion form");
    });
  });
});

/* ================= GROUP B — observation pass (scratch table) ================= */

describe('GROUP B: observation table + designated must-match assertions (roadmap F0.2)', () => {
  beforeAll(() => {
    mkdirSync(OBS_DIR, { recursive: true });
    const cell = (v: unknown): string => String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const compact = (v: unknown, max = 180): string => {
      if (v === undefined) return cell('undefined');
      const s = JSON.stringify(v) ?? String(v);
      return cell(s.length > max ? `${s.slice(0, max)}…` : s);
    };
    /** evidence cell: keys + status only (Amendment A-WP6-1 keeps the table compact). */
    const evidenceSummary = (ev: unknown): string => {
      if (ev === null) return 'null';
      if (Array.isArray(ev)) return `array(${ev.length})`;
      if (typeof ev === 'object') {
        const rec = ev as Record<string, unknown>;
        const bits = [`keys=[${Object.keys(rec).join(',')}]`];
        if (typeof rec['availability'] === 'string') bits.push(`availability=${rec['availability']}`);
        if (typeof rec['status'] === 'string') bits.push(`status=${rec['status']}`);
        const ac = rec['assertion_count'] as Record<string, unknown> | undefined;
        if (ac !== null && typeof ac === 'object' && typeof ac['availability'] === 'string') {
          bits.push(`AC.availability=${ac['availability']}`);
        }
        return cell(bits.join(' '));
      }
      return compact(ev, 80);
    };

    const md: string[] = [
      '# WP6 Python conformance — observation pass (python, declaredType=UNIT)',
      '',
      'Generated by tests/conformance/python.conformance.test.ts (GROUP B).',
      'Observation table per Amendment A-WP6-1; the designated must-match fields',
      '(verdict + availability/collection-status) are asserted separately per roadmap',
      '§5 F0.2. Classification of expectation-vs-adapter-gap vs spec-vs-fixture gap is',
      'the owner §6.5 gate decision.',
      '',
      '## Summary (one row per fixture)',
      '',
      '| Fixture | Adapter | decidedBy | Status | Mismatches | Envelope (analysis/evaluation/completeness) |',
      '|---|---|---|---|---|---|',
    ];
    for (const id of PY_FIXTURE_IDS) {
      const r = unitResults.get(id)!;
      const e = r.actual.envelope;
      md.push(
        `| ${id} | ${r.adapterId ?? '—'} | ${r.decidedBy ?? '—'} | ${r.status} | ${r.mismatches.length} | ${e.analysisStatus}/${e.evaluationStatus}/${e.completeness} |`,
      );
    }
    md.push('', '## Mismatch detail (one row per mismatch; evidence = keys + status only)', '');
    md.push('| Fixture | Adapter | Expected | Actual | Evidence | diagnostics.reason |');
    md.push('|---|---|---|---|---|---|');
    for (const id of PY_FIXTURE_IDS) {
      for (const m of unitResults.get(id)!.mismatches) {
        md.push(
          `| ${id} | ${m.adapter ?? '—'} | ${compact(m.expected)} | ${compact(m.actual)} | ${evidenceSummary(m.evidence)} | ${cell(m.diagnostics.reason)} |`,
        );
      }
    }
    writeFileSync(OBS_PATH, `${md.join('\n')}\n`, 'utf8');
  });

  it('observation table has exactly 15 fixture rows (one per python-capable fixture, summary section)', () => {
    const md = readFileSync(OBS_PATH, 'utf8');
    const summary = md.split('## Mismatch detail')[0];
    const rows = summary.split('\n').filter((l) => l.startsWith('| CF-'));
    expect(rows.length).toBe(PY_FIXTURE_IDS.length);
    const rowIds = rows.map((l) => l.split('|')[1].trim());
    expect(new Set(rowIds)).toEqual(new Set<string>(PY_FIXTURE_IDS));
  });

  it('mismatch detail section holds one row per live mismatch', () => {
    const md = readFileSync(OBS_PATH, 'utf8');
    const detail = md.split('## Mismatch detail')[1];
    const rows = detail.split('\n').filter((l) => l.startsWith('| CF-'));
    let live = 0;
    for (const r of unitResults.values()) live += r.mismatches.length;
    expect(rows.length).toBe(live);
  });

  /* ---- designated must-match assertions (roadmap §5 F0.2, plan task 2) ----
   * Consume the ALREADY-COMPUTED runFixture mismatches + collected records
   * (no new harness path, no fixture edit; the CF-INCOMP-001 sidecar expectation
   * itself was amended per owner ruling 2026-12-09). Designated fields: verdict
   * semantics + availability/collection-status semantics. Legitimate differences
   * are pinned explicitly below — never weakened. */

  /* Fixtures whose verdicts must match the sidecar (no legitimate difference) are
   * the 12 PY_FIXTURE_IDS minus CF-PARAM-002, expanded to one explicit test per
   * id below (CF-INCOMP-001 joined via the owner-ruling-2026-12-09 sidecar
   * amendment — sidecar pins INDETERMINATE = actual; CF-PARAM-002 stays pinned). */

  const verdictMismatchesOf = (id: string) =>
    unitResults.get(id)!.mismatches.filter((m) => m.diagnostics.reason === 'verdict does not match sidecar');

  /** Verdict mismatches as pinned rows: rule, expected result, actual result, test id (basename suffix). */
  const pinnedVerdictRows = (id: string) =>
    verdictMismatchesOf(id)
      .map((m) => {
        const exp = m.expected as { rule_id: string; result: string };
        const act = m.actual as { rule_id: string; result: string; test_id: string };
        return { rule_id: exp.rule_id, expected: exp.result, actual: act.result, test: act.test_id.split('/').pop() };
      })
      .sort((a, b) => `${a.rule_id}${a.test}`.localeCompare(`${b.rule_id}${b.test}`));

  describe('designated must-match: availability + collection-status', () => {
    it('CF-DISC-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-DISC-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-ASSERT-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-ASSERT-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-ASSERT-002: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-ASSERT-002')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-ASSERT-003: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-ASSERT-003')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-COND-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-COND-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-HELPER-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-HELPER-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-SETUP-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-SETUP-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-NEST-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-NEST-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-PARAM-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-PARAM-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-PARAM-002: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-PARAM-002')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-UNSUP-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-UNSUP-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-INCOMP-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-INCOMP-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it('CF-NORULE-001: no availability/coverage.status mismatch recorded', () => {
      const offending = unitResults
        .get('CF-NORULE-001')!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });
    it.each(NEW_RULE_FIXTURE_IDS)('%s: no availability/coverage.status mismatch recorded', (id) => {
      const offending = unitResults
        .get(id)!
        .mismatches.filter((m) => /availability|coverage/i.test(m.diagnostics.reason));
      expect(offending).toEqual([]);
    });

    it('pinned availability + coverage.status equal the merged sidecar expectation (all fixtures)', () => {
      let compared = 0;
      const pairs: Array<{ actual: unknown; expected: unknown }> = [];
      for (const id of PY_FIXTURE_IDS) {
        const sidecar = loadFixture(id).sidecar;
        // Same merge the harness compare path uses (harness.ts compareEvidence):
        // per-language branch wins over the shared block, key by key.
        const merged = mergeExpected(
          sidecar.expectedEvidenceByLanguage?.python?.perTest as Record<string, unknown> | undefined,
          sidecar.expectedEvidence?.perTest as Record<string, unknown> | undefined,
        );
        const expAc = merged?.['assertion_count'] as Record<string, unknown> | undefined;
        if (expAc === undefined) continue; // CF-NORULE-001 pins no assertion_count
        const expAvailability = expAc['availability'];
        const expCoverageStatus = (expAc['coverage'] as Record<string, unknown> | undefined)?.['status'];
        for (const t of analyses.get(id)!.tests ?? []) {
          const ac = t.evidence['assertion_count'] as unknown as Record<string, unknown> | undefined;
          const acCoverageStatus = (ac?.['coverage'] as Record<string, unknown> | undefined)?.['status'];
          if (expAvailability !== undefined) {
            pairs.push({ actual: ac?.['availability'] ?? null, expected: expAvailability ?? null });
            compared++;
          }
          if (expCoverageStatus !== undefined) {
            pairs.push({ actual: acCoverageStatus ?? null, expected: expCoverageStatus ?? null });
            compared++;
          }
        }
      }
      // Straight-line aggregate: every compared pair matches (the same
      // per-record expectation check, hoisted out of the data-building loops).
      expect(pairs.every((pair) => pair.actual === pair.expected)).toBe(true);
      expect(compared).toBeGreaterThan(0); // non-vacuous
      console.info(`[group-b-must-match] availability/coverage.status comparisons: ${compared}`);
    });
  });

  describe('designated must-match: verdict semantics', () => {
    it('CF-ASSERT-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-ASSERT-001')).toEqual([]);
    });
    it('CF-ASSERT-002: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-ASSERT-002')).toEqual([]);
    });
    it('CF-ASSERT-003: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-ASSERT-003')).toEqual([]);
    });
    it('CF-COND-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-COND-001')).toEqual([]);
    });
    it('CF-HELPER-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-HELPER-001')).toEqual([]);
    });
    it('CF-SETUP-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-SETUP-001')).toEqual([]);
    });
    it('CF-NEST-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-NEST-001')).toEqual([]);
    });
    it('CF-PARAM-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-PARAM-001')).toEqual([]);
    });
    it('CF-DISC-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-DISC-001')).toEqual([]);
    });
    it('CF-UNSUP-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-UNSUP-001')).toEqual([]);
    });
    it('CF-INCOMP-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-INCOMP-001')).toEqual([]);
    });
    it('CF-NORULE-001: verdicts match the sidecar (no verdict mismatch)', () => {
      expect(verdictMismatchesOf('CF-NORULE-001')).toEqual([]);
    });
    it.each(NEW_RULE_FIXTURE_IDS)('%s: verdicts match the sidecar (no verdict mismatch)', (id) => {
      expect(verdictMismatchesOf(id)).toEqual([]);
    });

    it('CF-PARAM-002: the 4 legitimate verdict differences are pinned (INDETERMINATE expected vs PASS actual)', () => {
      // Legitimate difference, kept explicit per plan task 2 — NOT weakened.
      // The evidence-side differences are licensed by the sidecar justifiedDifferences
      // (decisionRef ".opencode/plans/2026-12-02-phase6-137-umbrella.md ## Council
      // C4 RULING 2026-12-02"); the verdict difference itself has NO justifiedDifferences
      // entry → classification stays the owner §6.5 gate decision.
      expect(pinnedVerdictRows('CF-PARAM-002')).toEqual([
        {
          rule_id: 'CT-INT-001',
          expected: 'INDETERMINATE',
          actual: 'PASS',
          test: 'sample.py#test_mixed_literal@11:0',
        },
        {
          rule_id: 'CT-INT-001',
          expected: 'INDETERMINATE',
          actual: 'PASS',
          test: 'sample.py#test_param_comprehension@7:0',
        },
        {
          rule_id: 'CT-INT-001',
          expected: 'INDETERMINATE',
          actual: 'PASS',
          test: 'sample.py#test_param_indirect@16:0',
        },
        {
          rule_id: 'CT-INT-004',
          expected: 'INDETERMINATE',
          actual: 'PASS',
          test: 'sample.py#test_mixed_literal@11:0',
        },
      ]);
    });

    it('CF-INCOMP-001: owner ruling 2026-12-09 sidecar amendment — verdict + diagnostic reasons match (was: unlicensed drift pin)', () => {
      // Owner ruling 2026-12-09: CF-INCOMP-001 = SIDEcar amendment, not collector
      // regression (Gate 0 condition 1 closure). The sidecar now pins python
      // CT-INT-004 = INDETERMINATE (per-language expectedFindings record shape,
      // README 'Sidecar finding shape') with expectedDiagnosticsByLanguage.python
      // .reasons ['unresolved call'] — the collector's unresolved-call UC signal
      // and the engine's INDETERMINATE for it. Both compare directions must be
      // clean: the verdict matches, and the reason is expected (no 'unexpected
      // diagnostic reasons present') and still emitted (no 'expected diagnostic
      // reason absent from run'). Never weakened — the pre-amendment drift pin
      // (PASS expected vs INDETERMINATE actual, reasonMismatch ['unresolved call'])
      // is resolved by the amendment, not deleted silently.
      expect(pinnedVerdictRows('CF-INCOMP-001')).toEqual([]);
      const reasonMismatches = unitResults
        .get('CF-INCOMP-001')!
        .mismatches.filter(
          (m) =>
            m.diagnostics.reason === 'unexpected diagnostic reasons present' ||
            m.diagnostics.reason === 'expected diagnostic reason absent from run',
        );
      expect(reasonMismatches).toEqual([]);
    });
  });

  describe('availability semantics — UNKNOWN ⇒ no numeric value', () => {
    it('no record carries availability UNKNOWN with a numeric value (roadmap §4 rule 4)', () => {
      let unknownRecords = 0;
      let knownRecords = 0;
      const unknownNumericValues: unknown[] = [];
      for (const a of analyses.values()) {
        for (const t of a.tests ?? []) {
          const ac = t.evidence['assertion_count'];
          if (ac === undefined) continue;
          if (ac.availability === Availability.UNKNOWN) {
            unknownRecords++;
            // UNKNOWN ⇒ no numeric value (roadmap :62 skill Tier wording):
            if ((ac.value ?? null) !== null) unknownNumericValues.push(ac.value);
          }
          if (ac.availability === Availability.KNOWN) knownRecords++;
        }
      }
      // Straight-line aggregate: no UNKNOWN record carries a numeric value.
      expect(unknownNumericValues).toEqual([]);
      expect(knownRecords).toBeGreaterThan(0); // non-vacuous: KNOWN records exist
      // Observed (recorded verbatim for the checkpoint): the python catalog pins
      // NO UNKNOWN-availability expectation — every merged python expectation is
      // KNOWN; the UNKNOWN branches live on the TS side (CF-COND-001/CF-PARAM-001/
      // CF-PARAM-002 ts branches; CF-UNSUP-001 shared+ts). The invariant is guarded
      // conditionally here; nothing is fabricated to make it look exercised.
      console.info(`[group-b-availability] UNKNOWN=${unknownRecords} KNOWN=${knownRecords}`);
    });
  });
});
