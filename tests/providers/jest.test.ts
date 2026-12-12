/**
 * GREEN provider tests for Jest-first producer-report ingestion (T4 written
 * first, TDD RED; T5 landed src/providers/jest.ts — the suite is green, the
 * import below resolves).
 *
 * Seam: src/providers/jest.ts applyJestReport (mirrors applyCoverageReport),
 * tested at the provider seam per plan T4 (not via CLI).
 *
 * Semantics encoded from docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md:
 * - advisory per-declaration flaky-signal record on testResults[].evidence,
 *   PRESENT-ONLY, advisory-only (never gates verdict/exit) — ADR-049 decision 1
 * - derivation: status === 'passed' && invocations > 1 ⇒ within-report
 *   disagreement (stop-on-pass inference) — ADR-049 decision 2
 * - duplicates → INDETERMINATE (title join ambiguous) — ADR-049 decision 3 + D8
 * - revision mismatch → UNKNOWN (no stale signal) — ADR-049 decision 2
 * - unknown-shape reports (missing fields) → INDETERMINATE — ADR-049 decision 7
 *
 * ADR-049 ambiguity flags (conservative encodings — see checkpoint t4 notes):
 * 1. The advisory field name was deferred by ADR-049 to T5 (t0-planner-notes.md:77
 *    proposal 'flaky_signal'); T5 fixed it as `flaky_signal` (JEST_FLAKY_SIGNAL,
 *    src/providers/jest.ts:33). FLAKY_FIELD below mirrors that key.
 * 2. Derived-disagreement value shape: encoded value === true + KNOWN.
 * 3. INDET carrier: encoded value === RuleResult.INDETERMINATE + UNKNOWN.
 * 4. it.each 1:N rows: encoded INDET (conservative, never guess).
 * 5. Revision opts naming mirrors coverage (sourceRevision/analyzedRevision).
 */

import { join } from 'path';

import { applyJestReport } from '../../src/providers/jest';
import { Availability, EvidenceRecord } from '../../src/core/evidence';
import { RuleResult } from '../../src/core/result';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';

/**
 * Advisory field name — fixed at T5 as `flaky_signal` (exported
 * JEST_FLAKY_SIGNAL, src/providers/jest.ts:33); ADR-049 decision 1 fixes
 * presence/semantics only. This literal mirrors the src-side key, not an
 * independent spelling.
 */
const FLAKY_FIELD = 'flaky_signal';

function fixture(name: string): string {
  return join(__dirname, '..', 'fixtures', name);
}

/** Mirrors tests/providers/coverage.test.ts analysisWith (named declarations). */
function analysisWith(
  file: string,
  decls: Array<{ name: string; line: number; declaration?: string }>,
): AnalysisOutput {
  return {
    subject: {
      id: `${file}#file`,
      name: file,
      file,
      language: 'typescript',
      framework: 'jest',
      type: TestType.UNIT,
    },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: {},
    capabilities: { typescript: CapabilityStatus.AVAILABLE },
    tests: decls.map((d) => ({
      test: {
        id: `${file}#${d.declaration ?? 'it'}@${d.line}`,
        name: d.name,
        line: d.line,
        declaration: d.declaration ?? 'it',
      },
      analysis: {
        status: AnalysisStatus.SUCCESS,
        completeness: Completeness.COMPLETE,
        scope: 'test-body',
        test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
      },
      evidence: {},
      declaration_gap: null,
    })),
  };
}

function advisoryFor(out: AnalysisOutput, declIndex = 0): EvidenceRecord | undefined {
  return out.tests?.[declIndex]?.evidence[FLAKY_FIELD];
}

const SAMPLE = 'jest-sample.test.ts';
const ONE_DECL = [{ name: 'adds two numbers', line: 2 }];

describe('jest provider (applyJestReport) — advisory flaky signal', () => {
  it('clean pass (invocations 1, passed) emits NO advisory signal', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-clean-pass.json'));
    // Advisory-only (ruling 5): verdict-bearing status untouched.
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    // Present-only (ADR-049 decision 1): absent when no disagreement derived.
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('retry-then-pass (invocations 2, passed) emits advisory flaky signal', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-retry-then-pass.json'));
    const rec = advisoryFor(out)!;
    // ADR-049 decision 2: passed && invocations > 1 ⇒ disagreement DERIVED.
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.KNOWN);
    // Flag 2 (checkpoint): value shape not fixed by ADR-049 — conservative
    // encoding: derived disagreement = true.
    expect(rec.value).toBe(true);
    // Advisory-only: per-scope analysis status untouched.
    expect(out.tests?.[0]?.analysis.status).toBe(AnalysisStatus.SUCCESS);
  });

  it('all-fail retries (invocations 2, failed) emit NO disagreement advisory', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-all-fail.json'));
    // Hard fail is failing, not flaky disagreement (t0 semantics table:
    // status failed ⇒ advisory absent).
    expect(advisoryFor(out)).toBeUndefined();
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
  });

  it('duplicate titles (>1 declaration, same title in file) → INDETERMINATE', () => {
    const out = applyJestReport(
      analysisWith(SAMPLE, [
        { name: 'adds two numbers', line: 2 },
        { name: 'adds two numbers', line: 5 },
      ]),
      fixture('jest-duplicate-titles.json'),
    );
    // ADR-049 decision 3 + D8: title join ambiguous → INDETERMINATE, never
    // guessed. Flag 3 (checkpoint): INDET carrier encoded conservatively as
    // value = INDETERMINATE + availability UNKNOWN.
    for (const idx of [0, 1]) {
      const rec = advisoryFor(out, idx)!;
      expect(rec).toBeDefined();
      expect(rec.value).toBe(RuleResult.INDETERMINATE);
      expect(rec.availability).toBe(Availability.UNKNOWN);
    }
  });

  it('revision mismatch → UNKNOWN (no stale signal)', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-retry-then-pass.json'), {
      sourceRevision: 'rev1',
      analyzedRevision: 'rev2',
    });
    const rec = advisoryFor(out)!;
    // ADR-049 decision 2: mismatch ⇒ UNKNOWN; coverage.ts:375-377 analog
    // carries a mismatch reason.
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('mismatch');
  });

  it('it.each 1:N row titles → aggregated/INDET per ADR D8', () => {
    const out = applyJestReport(
      analysisWith(SAMPLE, [{ name: 'adds two numbers', line: 2, declaration: 'it.each' }]),
      fixture('jest-it-each.json'),
    );
    // ADR-049 D8: it.each row titles collide with (file, title) identity →
    // INDETERMINATE, never guessed. Flag 4 (checkpoint): conservative INDET.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('missing invocations field → INDETERMINATE (unknown shape)', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-missing-invocations.json'));
    // ADR-049 decision 7 (supported-shape statement): field-shape validation
    // before derivation; missing invocations → INDETERMINATE (t0:82).
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('skipped (pending) → no signal', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-skipped.json'));
    expect(advisoryFor(out)).toBeUndefined();
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
  });

  it('missing report file does not crash and fabricates nothing', () => {
    const base = analysisWith(SAMPLE, ONE_DECL);
    const out = applyJestReport(base, join(__dirname, '..', 'fixtures', 'jest-does-not-exist.json'));
    // applyCoverageReport degrade-and-never-crash analog (ADR-049 decision 2).
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('malformed JSON does not crash and fabricates nothing', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-malformed.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });
});

describe('jest provider — buildIndex / file-resolution edge paths (T7 coverage)', () => {
  it('entry keyed by testFilePath (no name) is indexed', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-test-file-path.json'));
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.value).toBe(true);
  });

  it('malformed testResults/assertionResults entries are skipped; the valid entry still indexes', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-malformed-entries.json'));
    // Junk entries (null/primitive/array, non-string name, non-array
    // assertionResults, title-less rows) degrade-and-skip; the well-formed
    // retry-then-pass row still yields the derived signal.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.value).toBe(true);
  });

  it('testResults not an array → envelope untouched', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-no-test-results.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('top-level null report → untouched', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-null-report.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('top-level array report → untouched', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-array-report.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('subject file absent from the report → untouched', () => {
    const out = applyJestReport(analysisWith('other-file.test.ts', ONE_DECL), fixture('jest-retry-then-pass.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(advisoryFor(out)).toBeUndefined();
  });

  it('single unambiguous basename match (absolute subject path) → signal', () => {
    const out = applyJestReport(
      analysisWith('/virtual/abs/jest-sample.test.ts', ONE_DECL),
      fixture('jest-retry-then-pass.json'),
    );
    // Exact normalized key misses; one basename candidate resolves the join.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.value).toBe(true);
  });

  it('ambiguous basename match (>1 candidates) → INDETERMINATE for every declaration', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-ambiguous-basename.json'));
    // ADR-049 decision 3: the (file, title) join cannot be established.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.reason).toContain('ambiguous');
  });

  it('declaration title not present in the report → no advisory', () => {
    const out = applyJestReport(
      analysisWith(SAMPLE, [{ name: 'never reported', line: 2 }]),
      fixture('jest-retry-then-pass.json'),
    );
    expect(advisoryFor(out)).toBeUndefined();
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
  });

  it('multiple assertionResults share the (file, title) key → INDETERMINATE', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-duplicate-rows.json'));
    // Report-side duplication (distinct from declaration-side duplication):
    // the rows themselves make the join ambiguous.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('unknown assertion status shape → INDETERMINATE (ADR-049 decision 7)', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-unknown-status.json'));
    // Field-shape validation BEFORE derivation: status outside the jest
    // 29.7.0 union degrades, never derives.
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.value).toBe(RuleResult.INDETERMINATE);
    expect(rec.availability).toBe(Availability.UNKNOWN);
  });

  it('analysis without per-declaration tests → untouched', () => {
    const base = analysisWith(SAMPLE, ONE_DECL);
    const out = applyJestReport({ ...base, tests: undefined }, fixture('jest-retry-then-pass.json'));
    expect(out.analysis.status).toBe(AnalysisStatus.SUCCESS);
    expect(out.tests).toBeUndefined();
  });

  it('revision unknown with a declared analyzedRevision → UNKNOWN "revision unknown" reason', () => {
    const out = applyJestReport(analysisWith(SAMPLE, ONE_DECL), fixture('jest-retry-then-pass.json'), {
      analyzedRevision: 'rev2',
    });
    // Freshness gate: an undefined report revision cannot establish freshness
    // (mirrors src/providers/coverage.ts undefined-revision behavior).
    const rec = advisoryFor(out)!;
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('revision unknown');
  });
});
