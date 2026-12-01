import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';

import { parseMutationReport, applyMutationReport, MutationReportOptions } from '../../src/providers/mutation';
import { Availability, CollectionStatus, EVIDENCE_SCOPE_TEST_BODY, Provenance } from '../../src/core/evidence';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-mutation-fixtures');

function tmpFile(name: string, content: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, content, 'utf8');
  return p;
}

// The real schema-v2 Stryker sample from reports/WP4.6-mutation-schema.md:19,
// verbatim. schemaVersion "2", no `thresholds` key (the sample omits it), one
// Killed and one Survived mutant.
const REAL_SAMPLE =
  '{"schemaVersion":"2","files":{"src/a.ts":{"language":"typescript","source":"function a() { return true; }","mutants":[{"id":"0","mutatorName":"BooleanLiteral","replacement":"false","location":{"start":{"line":2,"column":0},"end":{"line":2,"column":1}},"status":"Survived","coveredBy":["T1"],"killedBy":[],"testsCompleted":1},{"id":"1","mutatorName":"BlockStatement","replacement":"{}","location":{"start":{"line":3,"column":0},"end":{"line":3,"column":1}},"status":"Killed","coveredBy":["T1"],"killedBy":["T1"],"testsCompleted":1}]}},"testFiles":{"a.test.ts":{"tests":[{"id":"T1","name":"checks a","location":{"start":{"line":1,"column":0},"end":{"line":1,"column":8}}}]}}}';

function analysisWith(file: string): AnalysisOutput {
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
    tests: [],
  };
}

describe('mutation provider — failure behavior (never fabricate)', () => {
  it('missing report -> UNKNOWN + reason, never zero', () => {
    const out = applyMutationReport(analysisWith('src/a.ts'), join(TMP, 'does-not-exist.json'));
    const rec = out.evidence.mutation_score;
    expect(rec).toBeDefined();
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.value).not.toBe(0);
    expect(rec.reason).toContain('unable to read');
    expect(rec.provenance).toBe(Provenance.EXTERNAL);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
  });

  it('malformed JSON -> UNKNOWN + reason', () => {
    const p = tmpFile('malformed.json', '{not json');
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('malformed');
  });

  // 2026-11-29 co3-vocab: missing `files` now has its own malformed-report reason;
  // the old `unsupported` string covered root/schema/files outcomes indistinguishably.
  it('missing files object -> UNKNOWN + distinct malformed reason', () => {
    const p = tmpFile('unsupported.json', JSON.stringify({ schemaVersion: '2', note: 'nope' }));
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('malformed mutation report: missing or invalid files object');
  });
});

describe('mutation provider — real schema-v2 sample', () => {
  it('parses Killed/Survived statuses into EXTERNAL EvidenceRecords with provider fields', () => {
    const p = tmpFile('real-sample.json', REAL_SAMPLE);
    const r = parseMutationReport(p, {
      provider: 'stryker',
      provider_version: '8.0.0',
      source_revision: 'abc123',
    });
    expect(r.provider).toBe('stryker');
    expect(r.provider_version).toBe('8.0.0');
    expect(r.source_revision).toBe('abc123');
    expect(r.records.size).toBe(1);

    const rec = r.records.get('src/a.ts')!;
    expect(rec.type).toBe('mutation_score');
    expect(rec.provenance).toBe(Provenance.EXTERNAL);
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.provider).toBe('stryker');
    expect(rec.provider_version).toBe('8.0.0');
    expect(rec.source_revision).toBe('abc123');
    expect(rec.collector_version).toBe('8.0.0');
    expect(rec.scope).toBe('test-body');
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
  });

  it('computes score as detected/valid, never fabricated (1 killed / 2 valid = 0.5)', () => {
    const p = tmpFile('real-sample2.json', REAL_SAMPLE);
    const r = parseMutationReport(p);
    const score = r.records.get('src/a.ts')!.value as Record<string, number>;
    expect(score.killed).toBe(1);
    expect(score.survived).toBe(1);
    expect(score.detected).toBe(1);
    expect(score.valid).toBe(2);
    expect(score.score).toBe(0.5);
  });
});

describe('mutation provider — status handling and score math', () => {
  function fileWith(statuses: string[]): string {
    const mutants = statuses.map((status, i) => ({ id: String(i), mutatorName: 'X', status }));
    return JSON.stringify({
      schemaVersion: '2',
      files: { 'src/a.ts': { language: 'typescript', source: '', mutants } },
    });
  }

  it('maps all eight statuses: detected=Killed+Timeout, valid excludes errors/ignored/pending', () => {
    const p = tmpFile(
      'all-statuses.json',
      fileWith(['Killed', 'Survived', 'Timeout', 'NoCoverage', 'CompileError', 'RuntimeError', 'Ignored', 'Pending']),
    );
    const r = parseMutationReport(p);
    const rec = r.records.get('src/a.ts')!;
    const v = rec.value as Record<string, number>;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(v.killed).toBe(1);
    expect(v.survived).toBe(1);
    expect(v.timeout).toBe(1);
    expect(v.noCoverage).toBe(1);
    expect(v.compileError).toBe(1);
    expect(v.runtimeError).toBe(1);
    expect(v.ignored).toBe(1);
    expect(v.pending).toBe(1);
    expect(v.detected).toBe(2); // Killed + Timeout
    expect(v.valid).toBe(4); // Killed + Timeout + Survived + NoCoverage
    expect(v.score).toBe(0.5);
  });

  it('score is computed only from present statuses (Survived-only report = 0)', () => {
    const p = tmpFile('survived-only.json', fileWith(['Survived', 'Survived']));
    const rec = parseMutationReport(p).records.get('src/a.ts')!;
    const v = rec.value as Record<string, number>;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(v.valid).toBe(2);
    expect(v.detected).toBe(0);
    expect(v.score).toBe(0);
  });

  it('no valid mutants (ignored/pending only) -> UNKNOWN, never a fabricated score', () => {
    const p = tmpFile('ignored-only.json', fileWith(['Ignored', 'Pending']));
    const rec = parseMutationReport(p).records.get('src/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('no valid mutants');
  });

  it('unrecognized status -> UNKNOWN per file, never a partially fabricated score', () => {
    const p = tmpFile('bad-status.json', fileWith(['Killed', 'NotARealStatus']));
    const rec = parseMutationReport(p).records.get('src/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('unrecognized');
  });

  it('schemaVersion "2.0.0" dotted sub-version is tolerated', () => {
    const p = tmpFile(
      'dotted.json',
      JSON.stringify({
        schemaVersion: '2.0.0',
        files: { 'src/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Killed' }] } },
      }),
    );
    const rec = parseMutationReport(p).records.get('src/a.ts')!;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect((rec.value as Record<string, number>).killed).toBe(1);
  });

  it('empty files object -> no file entries reason, no records', () => {
    const p = tmpFile('empty-files.json', JSON.stringify({ schemaVersion: '2', files: {} }));
    const r = parseMutationReport(p);
    expect(r.records.size).toBe(0);
    expect(r.reason).toContain('no file entries');
  });
});

describe('mutation provider — apply and revision mismatch', () => {
  it('apply matches the subject file by exact normalized path only (no basename fallback)', () => {
    const p = tmpFile(
      'apply.json',
      JSON.stringify({
        schemaVersion: '2',
        files: { '/abs/dir/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Killed' }] } },
      }),
    );
    const out = applyMutationReport(analysisWith('a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.mutation_score.value).toBeUndefined();
    expect(out.evidence.mutation_score.reason).toContain('no mutation data for a.ts');
    // mutation is file-level only: no per-declaration attribution (roadmap:1086).
    expect(out.tests).toEqual([]);
  });

  it('apply matches an exact absolute path', () => {
    const p = tmpFile(
      'apply-exact.json',
      JSON.stringify({
        schemaVersion: '2',
        files: { '/abs/dir/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Killed' }] } },
      }),
    );
    const out = applyMutationReport(analysisWith('/abs/dir/a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.KNOWN);
    expect((out.evidence.mutation_score.value as Record<string, number>).killed).toBe(1);
    expect(out.tests).toEqual([]);
  });

  it('duplicate basenames from different directories: exact match only', () => {
    const p = tmpFile(
      'apply-dup.json',
      JSON.stringify({
        schemaVersion: '2',
        files: {
          '/one/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Killed' }] },
          '/two/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Survived' }] },
        },
      }),
    );
    const exact = applyMutationReport(analysisWith('/one/a.ts'), p);
    expect(exact.evidence.mutation_score.availability).toBe(Availability.KNOWN);
    expect((exact.evidence.mutation_score.value as Record<string, number>).killed).toBe(1);

    const byBasename = applyMutationReport(analysisWith('a.ts'), p);
    expect(byBasename.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(byBasename.evidence.mutation_score.reason).toContain('no mutation data for a.ts');
  });

  it('subject file absent from report -> UNKNOWN with reason', () => {
    const p = tmpFile(
      'apply-miss.json',
      JSON.stringify({
        schemaVersion: '2',
        files: {
          'x.ts': { language: 'ts', source: '', mutants: [{ id: '0', status: 'Killed' }] },
          'y.ts': { language: 'ts', source: '', mutants: [{ id: '0', status: 'Killed' }] },
        },
      }),
    );
    const out = applyMutationReport(analysisWith('a.ts'), p);
    expect(out.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(out.evidence.mutation_score.reason).toContain('no mutation data for a.ts');
  });

  it('stale revision mismatch -> UNKNOWN, never a definitive score', () => {
    const p = tmpFile('mismatch.json', REAL_SAMPLE);
    const r = parseMutationReport(p, { source_revision: 'rev1', analyzedRevision: 'rev2' });
    expect(r.mismatch).toBe(true);
    const rec = r.records.get('src/a.ts')!;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('does not match analyzed revision');
  });

  it('defaults: provider stryker, version 1.0.0, revision unknown', () => {
    const p = tmpFile('defaults.json', REAL_SAMPLE);
    const r = parseMutationReport(p);
    expect(r.provider).toBe('stryker');
    expect(r.provider_version).toBe('1.0.0');
    expect(r.source_revision).toBe('unknown');
  });
});

describe('evidence provenance/completeness (WP2.3 regression)', () => {
  // (a) apply-side unknownRecord (mutation.ts:360): subject file missing from a parsed report
  // still yields an EXTERNAL record — never a fabricated score, never an absent record.
  it('apply: subject file absent → mutation_score record is EXTERNAL, tests untouched (file-level only)', () => {
    const p = tmpFile(
      'prov-apply-miss.json',
      JSON.stringify({
        schemaVersion: '2',
        files: { 'other.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Killed' }] } },
      }),
    );
    const out = applyMutationReport(analysisWith('a.ts'), p);
    const rec = out.evidence.mutation_score;
    expect(rec.provenance).toBe(Provenance.EXTERNAL);
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toContain('no mutation data for a.ts');
    expect(rec.scope).toBe(EVIDENCE_SCOPE_TEST_BODY);
    expect(out.tests).toEqual([]);
  });

  // (a) buildRecord value-undefined branch (mutation.ts:210): no valid mutants → EXTERNAL,
  // UNKNOWN, no score — never a fabricated zero.
  it('parse: ignored/pending only → UNKNOWN record is EXTERNAL with no fabricated score', () => {
    const p = tmpFile(
      'prov-ignored.json',
      JSON.stringify({
        schemaVersion: '2',
        files: { 'src/a.ts': { language: 'typescript', source: '', mutants: [{ id: '0', status: 'Ignored' }] } },
      }),
    );
    const rec = parseMutationReport(p).records.get('src/a.ts')!;
    expect(rec.provenance).toBe(Provenance.EXTERNAL);
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.reason).toContain('no valid mutants');
  });

  // (b) Mutation evidence is file-level only (roadmap:1086): no per-declaration records are
  // ever derived from it; scope stays test-body on the subject record and tests is untouched.
  it('apply: file-level record only — scope test-body, EXTERNAL provenance, tests array untouched', () => {
    const p = tmpFile('prov-filelevel.json', REAL_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    expect(out.tests).toEqual([]);
    const rec = out.evidence.mutation_score;
    expect(rec.scope).toBe(EVIDENCE_SCOPE_TEST_BODY);
    expect(rec.provenance).toBe(Provenance.EXTERNAL);
    expect((rec.value as Record<string, number>).score).toBe(0.5);
  });
});

describe('mutation provider — mutationSourceRevision wiring (phase9 3.2)', () => {
  it('provided == analyzedRevision → normal scoring', () => {
    const p = tmpFile('msr-match.json', REAL_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p, {
      mutationSourceRevision: 'rev1',
      analyzedRevision: 'rev1',
    });
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect((rec.value as Record<string, number>).score).toBe(0.5);
  });

  it('provided != analyzedRevision → UNKNOWN/UNAVAILABLE with mismatch reason', () => {
    const p = tmpFile('msr-mismatch.json', REAL_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p, {
      mutationSourceRevision: 'rev1',
      analyzedRevision: 'rev2',
    });
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toBe('mutation report revision rev1 does not match analyzed revision rev2');
  });

  it('missing mutationSourceRevision with analyzedRevision → missing reason (distinct)', () => {
    const p = tmpFile('msr-missing.json', REAL_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p, { analyzedRevision: 'rev2' });
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    expect(rec.reason).toBe('mutation report revision unknown; freshness cannot be established');
  });

  it('no mutation report at all → no mutation_score evidence key', () => {
    const out = analysisWith('src/a.ts');
    expect(out.evidence.mutation_score).toBeUndefined();
  });
});

// CT-MUT-001 wiring unit (plan 2026-11-18-ct-mut-001-wiring-seam.md task 2).
// The provider today has NO mapping input: a test-scoped subject whose report
// key is the SOURCE file degrades to UNKNOWN. A coverage-map-style
// `<testfile>=<srckey>` entry must redirect the subject to the report key,
// exactly as applyCoverageReport does (coverage.ts:513-551), while keeping the
// evidence FILE-LEVEL ONLY (roadmap:1086) — never a per-declaration record.
describe('mutation provider — coverage-map-style mapping (CT-MUT-001 wiring unit)', () => {
  const TEST_FILE = '/abs/dir/sample.test.ts';
  const SRC_KEY = 'src/index.js';

  /** A schema-v2 report keyed to `srcKey`, one mutant per status. */
  function reportKeyedTo(srcKey: string, statuses: string[], name: string): string {
    const mutants = statuses.map((status, i) => ({ id: String(i), mutatorName: 'X', status }));
    return tmpFile(
      name,
      JSON.stringify({
        schemaVersion: '2',
        files: { [srcKey]: { language: 'typescript', source: '', mutants } },
      }),
    );
  }

  /**
   * `coverageMap` is a first-class MutationReportOptions key (task 3); the value
   * uses the string `<from>=<to>` form, matching how cli.ts stores parsed
   * --coverage-map values and how toCoverageMappings normalizes a single string.
   */
  function mappedOpts(from: string, to: string): MutationReportOptions {
    return { coverageMap: `${from}=${to}` };
  }

  it('maps subject to a present report key -> KNOWN score, reason contains "mutation mapped from"', () => {
    const p = reportKeyedTo(SRC_KEY, ['Survived', 'Killed'], 'ct-mut-001-map-present.json');
    const out = applyMutationReport(analysisWith(TEST_FILE), p, mappedOpts(TEST_FILE, SRC_KEY));
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.KNOWN);
    expect(rec.coverage.status).toBe(CollectionStatus.COMPLETE);
    expect((rec.value as Record<string, number>).score).toBe(0.5);
    // The reason names the mapping, so a mapped score is never silently a score.
    expect(rec.reason).toContain('mutation mapped from');
    expect(rec.reason).toContain(TEST_FILE);
    expect(rec.reason).toContain(SRC_KEY);
  });

  it('maps subject to an absent report key -> UNKNOWN, reason names mapping and mapped target', () => {
    const p = reportKeyedTo(SRC_KEY, ['Survived', 'Killed'], 'ct-mut-001-map-absent.json');
    const mappedTo = 'src/absent.js';
    const out = applyMutationReport(analysisWith(TEST_FILE), p, mappedOpts(TEST_FILE, mappedTo));
    const rec = out.evidence.mutation_score;
    expect(rec.availability).toBe(Availability.UNKNOWN);
    expect(rec.value).toBeUndefined();
    expect(rec.coverage.status).toBe(CollectionStatus.UNAVAILABLE);
    // Mirrors coverage.ts:547-551: the mapping and the mapped target are named.
    expect(rec.reason).toContain('mutation mapped from');
    expect(rec.reason).toContain(mappedTo);
    expect(rec.reason).toContain('no mutation data for');
  });

  it('no mapping -> exact-match behavior byte-unchanged', () => {
    const p = reportKeyedTo(TEST_FILE, ['Survived', 'Killed'], 'ct-mut-001-map-none.json');
    const exact = applyMutationReport(analysisWith(TEST_FILE), p);
    expect(exact.evidence.mutation_score.availability).toBe(Availability.KNOWN);
    expect((exact.evidence.mutation_score.value as Record<string, number>).score).toBe(0.5);
    // No mapping reason on the exact-match path.
    expect(exact.evidence.mutation_score.reason).toBeUndefined();
    // An empty option object changes nothing: the record is byte-identical.
    const withEmptyOpts = applyMutationReport(analysisWith(TEST_FILE), p, {});
    expect(withEmptyOpts.evidence.mutation_score).toEqual(exact.evidence.mutation_score);
    // And a non-matching subject still degrades exactly as before — no basename fallback.
    const miss = applyMutationReport(analysisWith('/abs/dir/other.test.ts'), p);
    expect(miss.evidence.mutation_score.availability).toBe(Availability.UNKNOWN);
    expect(miss.evidence.mutation_score.reason).toBe('no mutation data for /abs/dir/other.test.ts');
  });

  it('file-level only: out.tests untouched, no per-declaration records', () => {
    const p = reportKeyedTo(SRC_KEY, ['Survived', 'Killed'], 'ct-mut-001-map-filelevel.json');
    const base = analysisWith(TEST_FILE);
    const before: AnalysisOutput = {
      ...base,
      tests: [
        {
          test: { id: `${TEST_FILE}#it@2:0`, name: 'checks a', line: 2, declaration: 'it' },
          analysis: base.analysis,
          evidence: {},
          declaration_gap: null,
        },
      ],
    };
    const out = applyMutationReport(before, p, mappedOpts(TEST_FILE, SRC_KEY));
    // roadmap:1086 — a mapping redirects the LOOKUP, it never writes a scope.
    expect(out.tests).toEqual(before.tests);
    expect(out.tests![0].evidence).toEqual({});
    expect(out.tests![0].evidence.mutation_score).toBeUndefined();
    const rec = out.evidence.mutation_score;
    expect(rec.scope).toBe(EVIDENCE_SCOPE_TEST_BODY);
    expect(rec.location).toBeUndefined();
  });
});

describe('sibling evidence records — uncovered_critical + coverage_range (Unit 1 backlog #2, RED)', () => {
  // Pinned: jev/record/ctmut001-payload-2026-11-30.md (sibling_evidence_records, 0.95).
  // Sibling EvidenceRecords in the SAME file-level evidence map alongside
  // mutation_score. mutation_score value stays a number (score) — unchanged.
  // uncovered_critical.value = number of mutants with status 'NoCoverage'
  //   (mutants in NO test coverage = uncovered critical lines).
  // coverage_range.value = number[][] of [startLine, endLine] pairs from
  //   mutants that ARE covered (status other than NoCoverage), union of mutant
  //   locations. Absent/unparseable report => UNKNOWN + reason (never fabricated).

  it('applyMutationReport emits sibling records alongside mutation_score', () => {
    const p = tmpFile('siblings-real.json', REAL_SAMPLE);
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    const unc = out.evidence['uncovered_critical'];
    const rng = out.evidence['coverage_range'];
    expect(unc).toBeDefined();
    expect(rng).toBeDefined();
    // REAL_SAMPLE: one Survived (coveredBy T1) + one Killed (coveredBy T1) => 0 NoCoverage.
    expect(unc.availability).toBe('KNOWN');
    expect(unc.value).toBe(0);
    expect(unc.provenance).toBe(Provenance.EXTERNAL);
    expect(unc.scope).toBe(EVIDENCE_SCOPE_TEST_BODY);
    // Both mutants covered: lines 2 and 3 => adjacent ranges merge into [2,3]
    // (dispatch spec: merged when overlapping OR adjacent; cf. the NoCoverage
    // case below expecting [1,3]).
    expect(rng.availability).toBe('KNOWN');
    expect(rng.value).toEqual([[2, 3]]);
    expect(rng.provenance).toBe(Provenance.EXTERNAL);
    expect(rng.scope).toBe(EVIDENCE_SCOPE_TEST_BODY);
    // score value is the MutationScore object; number semantics = .value.score
    // (pinned mutation.test.ts:111-119,:441)
    expect((out.evidence['mutation_score'].value as { score: number }).score).toBe(0.5);
  });

  it('NoCoverage mutants count into uncovered_critical', () => {
    const sample =
      '{"schemaVersion":"2","files":{"src/a.ts":{"mutants":[{"id":"0","mutatorName":"X","location":{"start":{"line":4,"column":0},"end":{"line":6,"column":1}},"status":"NoCoverage"},{"id":"1","mutatorName":"Y","location":{"start":{"line":1,"column":0},"end":{"line":1,"column":5}},"status":"Killed","coveredBy":["T1"]},{"id":"2","mutatorName":"Z","location":{"start":{"line":2,"column":0},"end":{"line":3,"column":9}},"status":"Survived","coveredBy":["T1"]}]}}}';
    const p = tmpFile('siblings-nocov.json', sample);
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    expect(out.evidence['uncovered_critical'].value).toBe(1);
    // covered mutants: line1-1, line2-3 => merged [1,3]
    expect(out.evidence['coverage_range'].value).toEqual([[1, 3]]);
  });

  it('unreadable/malformed report yields UNKNOWN siblings with reason (never fabricated)', () => {
    const out = applyMutationReport(analysisWith('src/missing.ts'), join(TMP, 'does-not-exist.json'));
    const unc = out.evidence['uncovered_critical'];
    const rng = out.evidence['coverage_range'];
    expect(unc.availability).toBe('UNKNOWN');
    expect(unc.value).toBeUndefined();
    expect(typeof unc.reason).toBe('string');
    expect(rng.availability).toBe('UNKNOWN');
    expect(rng.value).toBeUndefined();
    expect(typeof rng.reason).toBe('string');
  });

  it('zero-valid-mutants report (ignored only) yields UNKNOWN siblings with reason', () => {
    const sample =
      '{"schemaVersion":"2","files":{"src/a.ts":{"mutants":[{"id":"0","mutatorName":"X","location":{"start":{"line":1,"column":0},"end":{"line":1,"column":1}},"status":"Ignored"}]}}}';
    const p = tmpFile('siblings-ignored.json', sample);
    const out = applyMutationReport(analysisWith('src/a.ts'), p);
    expect(out.evidence['uncovered_critical'].availability).toBe('UNKNOWN');
    expect(out.evidence['coverage_range'].availability).toBe('UNKNOWN');
  });
});
