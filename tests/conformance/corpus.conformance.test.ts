/**
 * P5.2 — compatibility corpus conformance (roadmap §5.2, §5.9).
 *
 * Consumes tests/fixtures/corpus/manifest.json. For each corpus item:
 * - resolves the source file
 * - collects analysis via the registered adapter (direct collectAnalysis)
 * - asserts declared hard expectations (no crash, analysisStatus, completeness/
 *   assertionCount/availability when pinned) and records observed behavior
 *
 * Corpus is synthetic/minimized (no real repos copied; see manifest.realRepoLicenseCheck).
 * No new language adapters. No src changes.
 */

import { existsSync, readFileSync } from 'fs';
import { join, basename } from 'path';

import { TestType } from '../../src/core/analysis';
import type { AnalysisOutput } from '../../src/core/analysis';
import { Availability, CollectionStatus } from '../../src/core/evidence';
import { createBuiltInAdapterRegistry } from '../../src/application/composition';

/** The shipped built-in adapters, composed explicitly (no module-global default). */
const adapterRegistry = createBuiltInAdapterRegistry();

jest.setTimeout(120_000);

interface CorpusItem {
  id: string;
  category: string[];
  language: string;
  framework: string;
  version: string;
  syntaxBehavior: string;
  expectedEvidence: Record<string, unknown>;
  expectedLimitations: string[];
  rulesExercised: string[];
  source: string;
  synthetic: boolean;
  derivedFromReal: boolean;
  licenseCheck: string;
}

interface Manifest {
  schemaVersion: number;
  realReposUsed: unknown[];
  realRepoLicenseCheck: string;
  categoriesRequired: string[];
  items: CorpusItem[];
}

const CORPUS_DIR = join(__dirname, '..', 'fixtures', 'corpus');
const MANIFEST = JSON.parse(readFileSync(join(CORPUS_DIR, 'manifest.json'), 'utf8')) as Manifest;
const ITEMS = MANIFEST.items;

const TS_ADAPTER_ID = 'typescript-jest-adapter';
const PY_ADAPTER_ID = 'python-pytest-adapter';

function sourceFile(item: CorpusItem): string {
  const dir = join(CORPUS_DIR, item.id);
  // prefer explicit names; fall back to first sample.* / nested sample
  const candidates = [
    'sample.test.ts',
    'sample.ts',
    'sample.py',
    'packages/pkg-a/tests/sample.test.ts',
    'services/api/tests/test_nested.py',
  ];
  for (const c of candidates) {
    const p = join(dir, c);
    if (existsSync(p)) return p;
  }
  // nested search one level
  const entries = require('fs').readdirSync(dir, { withFileTypes: true }) as import('fs').Dirent[];
  for (const e of entries) {
    if (e.isDirectory()) {
      const sub = join(dir, e.name);
      const walk = (d: string): string | null => {
        for (const x of require('fs').readdirSync(d, { withFileTypes: true }) as import('fs').Dirent[]) {
          const p = join(d, x.name);
          if (x.isDirectory()) {
            const r = walk(p);
            if (r) return r;
          } else if (/sample\.(test\.)?(ts|js|py)$/.test(x.name)) return p;
        }
        return null;
      };
      const r = walk(sub);
      if (r) return r;
    }
  }
  throw new Error(`${item.id}: no source file found in ${dir}`);
}

function collect(item: CorpusItem): AnalysisOutput {
  const source = sourceFile(item);
  const adapterId = item.language === 'python' ? PY_ADAPTER_ID : TS_ADAPTER_ID;
  const adapter = adapterRegistry.get(adapterId);
  if (!adapter) throw new Error(`adapter not registered: ${adapterId}`);
  return adapter.collectAnalysis(source, { declaredType: TestType.UNIT } as any);
}

function assertionCount(out: AnalysisOutput): number | null {
  const tests = out.tests ?? [];
  if (tests.length === 0) {
    const v = (out.evidence['assertion_count'] as any)?.value;
    return typeof v === 'number' ? v : null;
  }
  let sum = 0;
  let saw = false;
  for (const t of tests) {
    const v = (t.evidence['assertion_count'] as any)?.value;
    if (typeof v === 'number') {
      sum += v;
      saw = true;
    }
  }
  return saw ? sum : null;
}

function hasMockSignal(out: AnalysisOutput): boolean {
  const tests = out.tests ?? [];
  for (const t of tests) {
    const sig: any = t.evidence['mock_interception_unverified'];
    if (!sig) continue;
    const count =
      typeof sig.value === 'number'
        ? sig.value
        : Number(sig?.mock_interception_unverified?.count ?? sig?.value?.count ?? 0);
    if (count > 0) return true;
  }
  const sig: any = (out.evidence as any)['mock_interception_unverified'];
  if (!sig) return false;
  const count =
    typeof sig.value === 'number'
      ? sig.value
      : Number(sig?.mock_interception_unverified?.count ?? sig?.value?.count ?? 0);
  return count > 0;
}

describe('P5.2 compatibility corpus (manifest-driven)', () => {
  it('manifest declares required categories and has 40-60 synthetic items, no real repos', () => {
    expect(MANIFEST.schemaVersion).toBe(1);
    expect(ITEMS.length).toBeGreaterThanOrEqual(40);
    expect(ITEMS.length).toBeLessThanOrEqual(60);
    expect(MANIFEST.realReposUsed).toEqual([]);
    expect(MANIFEST.realRepoLicenseCheck).toMatch(/No real repos copied/);
    const cats = new Set(ITEMS.flatMap((i) => i.category));
    for (const req of MANIFEST.categoriesRequired) {
      expect(cats.has(req)).toBe(true);
    }
    // every item has required metadata
    for (const item of ITEMS) {
      expect(item.id).toBeTruthy();
      expect(item.language).toBeTruthy();
      expect(item.framework).toBeTruthy();
      expect(item.syntaxBehavior).toBeTruthy();
      expect(item.expectedEvidence).toBeTruthy();
      expect(Array.isArray(item.expectedLimitations)).toBe(true);
      expect(Array.isArray(item.rulesExercised)).toBe(true);
      expect(item.rulesExercised.length).toBeGreaterThan(0);
      expect(typeof item.synthetic).toBe('boolean');
      expect(item.licenseCheck).toBeTruthy();
    }
  });

  it('every corpus source file exists', () => {
    for (const item of ITEMS) {
      const src = sourceFile(item);
      expect(existsSync(src)).toBe(true);
    }
  });

  describe('per-item collection (no crash, declared hard expectations)', () => {
    it.each(ITEMS.map((i) => [i.id, i] as const))('%s', (_id, item) => {
      const out = collect(item);
      // hard: no crash, has analysis status
      expect(out.analysis).toBeDefined();
      expect(out.analysis.status).toBeTruthy();

      const exp = item.expectedEvidence || {};

      if (exp.analysisStatus) {
        expect(out.analysis.status).toBe(exp.analysisStatus);
      }
      if (exp.completeness) {
        expect(out.analysis.completeness).toBe(exp.completeness);
      }
      if (typeof exp.assertionCount === 'number') {
        expect(assertionCount(out)).toBe(exp.assertionCount);
      }
      if (typeof exp.minDeclarationCount === 'number') {
        expect((out.tests ?? []).length).toBeGreaterThanOrEqual(exp.minDeclarationCount);
      }
      if (exp.declarationCount === 1) {
        expect((out.tests ?? []).length).toBe(1);
      }
      if (exp.zeroAssertionObserved === true) {
        // at least one test observed with 0 assertions
        const tests = out.tests ?? [];
        const hasZero = tests.some((t) => (t.evidence['assertion_count'] as any)?.value === 0);
        expect(hasZero).toBe(true);
      }
      if (exp.mockSignalPresent === true) {
        expect(hasMockSignal(out)).toBe(true);
      }
      if (exp.hasUnsupportedOrIndeterminateSignal === true) {
        // either incomplete/partial/unknown signal or indeterminate-ish evidence
        const tests = out.tests ?? [];
        const anyGap = tests.some((t) => {
          const ac: any = t.evidence['assertion_count'];
          if (!ac) return false;
          return (
            ac.availability === Availability.UNKNOWN ||
            ac.coverage?.status === CollectionStatus.PARTIAL ||
            String(ac.coverage?.status) === 'UNSUPPORTED'
          );
        });
        const fileLevelUnknown = Object.values(out.evidence || {}).some(
          (r: any) => r?.availability === Availability.UNKNOWN,
        );
        expect(anyGap || fileLevelUnknown || out.analysis.completeness !== 'COMPLETE').toBe(true);
      }
      // noCrash / observedBehaviorRecorded / adapterIngestsCoverage=false etc are observational: collection succeeding is the assertion
      expect(out.subject).toBeDefined();
    });
  });
});
