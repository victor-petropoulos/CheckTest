/**
 * Baseline projection + serialization tests (docs/baseline-contract.md §3,
 * §2.5, §6.1). Pins:
 *   - `baselineFromReport` is pure and deterministic (identical input +
 *     timestamp → identical bytes), with rules/adapters/files/findings/
 *     evidence/limitations in deterministic sorted order regardless of report
 *     order;
 *   - `serializeBaseline` emits the fixed key order of contract §3.1, LF
 *     newlines, a trailing newline, and no report-only fields (line numbers,
 *     `test_id`, locations, free-form reason prose, raw evidence payloads);
 *   - path normalization yields repo-relative POSIX paths and rejects absolute
 *     paths outside the working directory and `..` escapes;
 *   - secret-bearing projected content fails baseline validation (never
 *     written).
 */

import { join } from 'path';

import {
  BaselineError,
  baselineFromReport,
  normalizeEvidenceId,
  normalizeRepoPath,
  serializeBaseline,
  validateBaselineText,
} from '../../src/baseline';
import {
  CART_EVIDENCE_ID,
  CART_FILE,
  CART_FINDING_ID,
  DEFAULT_RULES,
  FIXED_FINGERPRINT,
  FIXED_TIMESTAMP,
  minimalReport,
  reportFinding,
  validBaseline,
} from './helpers';

const CONTEXT = {
  checktestVersion: '2.8.0',
  timestamp: FIXED_TIMESTAMP,
  selectedRules: DEFAULT_RULES,
  adapterVersion: '0.1.0',
};

describe('normalizeRepoPath', () => {
  it('keeps a repo-relative POSIX path as-is and strips a leading "./"', () => {
    expect(normalizeRepoPath('tests/unit/cart.test.ts')).toBe('tests/unit/cart.test.ts');
    expect(normalizeRepoPath('./tests/unit/cart.test.ts')).toBe('tests/unit/cart.test.ts');
  });

  it('normalizes an absolute path INSIDE the working directory to repo-relative', () => {
    const abs = join(process.cwd(), 'tests', 'unit', 'cart.test.ts');
    expect(normalizeRepoPath(abs)).toBe('tests/unit/cart.test.ts');
  });

  it('rejects an absolute path OUTSIDE the working directory (escape via ..)', () => {
    expect(() => normalizeRepoPath('/etc/passwd')).toThrow(BaselineError);
    expect(() => normalizeRepoPath('/etc/passwd')).toThrow(/non-portable path/);
  });

  it('rejects parent traversal, empty strings, and the cwd itself', () => {
    expect(() => normalizeRepoPath('../outside.ts')).toThrow(BaselineError);
    expect(() => normalizeRepoPath('tests/../../outside.ts')).toThrow(/non-portable path/);
    expect(() => normalizeRepoPath('')).toThrow(BaselineError);
    expect(() => normalizeRepoPath(process.cwd())).toThrow(/working directory/);
  });

  it('normalizes a backslash-separated relative path to POSIX separators', () => {
    expect(normalizeRepoPath('tests\\unit\\cart.test.ts')).toBe('tests/unit/cart.test.ts');
  });
});

describe('normalizeEvidenceId', () => {
  it('leaves file-level and already-relative evidence ids unchanged', () => {
    expect(normalizeEvidenceId('file:assertion_count')).toBe('file:assertion_count');
    expect(normalizeEvidenceId(CART_EVIDENCE_ID)).toBe(CART_EVIDENCE_ID);
  });

  it('normalizes an absolute file prefix in a test-scoped evidence id', () => {
    const abs = `${join(process.cwd(), 'tests', 'unit', 'cart.test.ts')}#it@12:0:assertion_count`;
    expect(normalizeEvidenceId(abs)).toBe(CART_EVIDENCE_ID);
  });

  it('returns an unrecognized id without a type colon unchanged', () => {
    expect(normalizeEvidenceId('opaque')).toBe('opaque');
  });
});

describe('baselineFromReport — projection and determinism', () => {
  it('is deterministic: identical report + timestamp → byte-identical serialization', () => {
    const a = serializeBaseline(baselineFromReport(minimalReport(), CONTEXT));
    const b = serializeBaseline(baselineFromReport(minimalReport(), CONTEXT));
    expect(a).toBe(b);
  });

  it('produces a valid baseline v1 document', () => {
    const text = serializeBaseline(baselineFromReport(minimalReport(), CONTEXT));
    expect(validateBaselineText(text)).toEqual([]);
  });

  it('pins the §3.1 top-level key order and LF/trailing-newline serialization', () => {
    const text = serializeBaseline(validBaseline());
    expect(text.endsWith('\n')).toBe(true);
    expect(text.includes('\r')).toBe(false);
    expect(Object.keys(JSON.parse(text) as Record<string, unknown>)).toEqual([
      'baselineFormatVersion',
      'checktestVersion',
      'schemaVersion',
      'repository',
      'timestamp',
      'config',
      'rules',
      'adapters',
      'scope',
      'completeness',
      'limitations',
      'findings',
    ]);
  });

  it('sorts rules by id when selectedRules are passed unsorted', () => {
    const baseline = baselineFromReport(minimalReport(), {
      ...CONTEXT,
      selectedRules: [
        { id: 'CT-INT-004', version: '1.0', status: 'active' },
        { id: 'CT-INT-001', version: '1.0', status: 'active' },
      ],
    });
    expect(baseline.rules.map((rule) => rule.id)).toEqual(['CT-INT-001', 'CT-INT-004']);
  });

  it('sorts findings deterministically by subject file then rule, regardless of report order', () => {
    const findingZ = reportFinding({
      ruleId: 'CT-INT-001',
      file: 'tests/z.test.ts',
      findingId: 'v1|CT-INT-001|tests%2Fz.test.ts|jest|it||z|',
      evidenceRefs: [],
    });
    const findingA = reportFinding({
      ruleId: 'CT-INT-004',
      ruleVersion: '1.0',
      file: 'tests/a.test.ts',
      findingId: 'v1|CT-INT-004|tests%2Fa.test.ts|jest|it||a|',
      evidenceRefs: [],
    });
    const report = minimalReport({
      test: { file: 'tests/a.test.ts' },
      ruleResults: [findingZ, findingA],
    });
    const baseline = baselineFromReport(report, {
      ...CONTEXT,
      selectedRules: [
        { id: 'CT-INT-001', version: '1.0', status: 'active' },
        { id: 'CT-INT-004', version: '1.0', status: 'active' },
      ],
    });
    expect(baseline.findings.map((finding) => finding.finding_identity.subject.file)).toEqual([
      'tests/a.test.ts',
      'tests/z.test.ts',
    ]);
  });

  it('sorts finding evidence by evidence_id and scope.capabilities keys', () => {
    const evidenceA = 'tests/unit/cart.test.ts#it@12:0:assertion_count';
    const evidenceB = 'tests/unit/cart.test.ts#it@12:0:line_coverage';
    const evidenceRecord = (id: string) => ({
      evidence_id: id,
      availability: 'KNOWN',
      provenance: 'DIRECT',
      origin: 'static_collector',
      collector_version: '0.1.0',
    });
    const finding = reportFinding({ evidenceRefs: [evidenceB, evidenceA] });
    const report = minimalReport({
      capabilities: { runtime_execution: 'UNAVAILABLE', assertion_forms: 'AVAILABLE' },
      evidence: {
        line_coverage: evidenceRecord(evidenceB),
        assertion_count: evidenceRecord(evidenceA),
      },
      ruleResults: [finding],
    });
    const baseline = baselineFromReport(report, CONTEXT);
    expect(baseline.findings[0].evidence.map((record) => record.evidence_id)).toEqual([evidenceA, evidenceB]);
    expect(Object.keys(baseline.scope.capabilities)).toEqual(['assertion_forms', 'runtime_execution']);
  });

  it('dedupes and sorts run-level limitations aggregated from finding evaluations', () => {
    const findingA = reportFinding({
      file: 'tests/a.test.ts',
      findingId: 'v1|CT-INT-001|tests%2Fa.test.ts|jest|it||a|',
      evidenceRefs: [],
    });
    (findingA.evaluation as Record<string, unknown>).limitations = [
      { kind: 'missing', reason_code: 'Z_REASON' },
      { kind: 'ambiguous', reason_code: 'A_REASON' },
    ];
    const findingB = reportFinding({
      file: 'tests/z.test.ts',
      findingId: 'v1|CT-INT-001|tests%2Fz.test.ts|jest|it||z|',
      evidenceRefs: [],
    });
    (findingB.evaluation as Record<string, unknown>).limitations = [{ kind: 'missing', reason_code: 'Z_REASON' }];
    const report = minimalReport({
      test: { file: 'tests/a.test.ts' },
      ruleResults: [findingB, findingA],
    });
    const baseline = baselineFromReport(report, CONTEXT);
    expect(baseline.limitations).toEqual([
      { kind: 'ambiguous', reason_code: 'A_REASON' },
      { kind: 'missing', reason_code: 'Z_REASON' },
    ]);
  });

  it('stores no report-only fields: no test_id, location, line, reason, or raw evidence payloads', () => {
    const text = serializeBaseline(baselineFromReport(minimalReport(), CONTEXT));
    for (const forbidden of ['"test_id"', '"location"', '"line"', '"reason"', '"evidence_refs"']) {
      expect(text).not.toContain(forbidden);
    }
    const parsed = JSON.parse(text) as Record<string, any>;
    // Evidence records carry only the compact provenance fields (§3.3.1).
    const allowedEvidenceKeys = [
      'evidence_id',
      'type',
      'availability',
      'provenance',
      'origin',
      'collector_version',
      'evidence_strength',
    ];
    for (const record of parsed.findings[0].evidence as Array<Record<string, unknown>>) {
      expect(allowedEvidenceKeys).toEqual(expect.arrayContaining(Object.keys(record)));
    }
    // test_type.value is a contract field (§3.2), not a raw evidence payload.
    expect(parsed.scope.test_type.value).toBe('UNIT');
  });

  it('normalizes an absolute in-repo report test path to repo-relative in scope and evidence', () => {
    const absFile = join(process.cwd(), 'tests', 'unit', 'cart.test.ts');
    const absEvidenceId = `${absFile}#it@12:0:assertion_count`;
    const finding = reportFinding({ evidenceRefs: [absEvidenceId] });
    (finding.finding_identity as Record<string, any>).subject.file = absFile;
    const report = minimalReport({
      test: { file: absFile },
      evidence: {
        assertion_count: {
          evidence_id: absEvidenceId,
          availability: 'KNOWN',
          provenance: 'DIRECT',
          origin: 'static_collector',
          collector_version: '0.1.0',
        },
      },
      ruleResults: [finding],
    });
    const baseline = baselineFromReport(report, CONTEXT);
    expect(baseline.scope.files).toEqual([CART_FILE]);
    expect(baseline.findings[0].finding_identity.subject.file).toBe(CART_FILE);
    expect(baseline.findings[0].evidence[0].evidence_id).toBe(CART_EVIDENCE_ID);
    expect(serializeBaseline(baseline)).not.toContain(process.cwd());
  });

  it('records caller-supplied repository id/revision and never infers one when absent', () => {
    const withRepo = baselineFromReport(minimalReport({ repository: { revision: 'abc123' } }), {
      ...CONTEXT,
      repositoryId: 'example/cart-service',
    });
    expect(withRepo.repository).toEqual({ id: 'example/cart-service', revision: 'abc123' });

    const withoutRepo = baselineFromReport(minimalReport(), CONTEXT);
    expect(withoutRepo.repository).toEqual({});
  });

  it('records the config fingerprint and summary as projected from the report', () => {
    const baseline = baselineFromReport(minimalReport(), CONTEXT);
    expect(baseline.config.fingerprint).toBe(FIXED_FINGERPRINT);
    expect(baseline.config.summary?.rules).toEqual(['CT-INT-001']);
  });

  it('never projects a secret-bearing limitation into a validatable baseline', () => {
    const finding = reportFinding();
    (finding.evaluation as Record<string, unknown>).limitations = [
      { kind: 'partial', detail: 'token=supersecretvalue' },
    ];
    const baseline = baselineFromReport(minimalReport({ ruleResults: [finding] }), CONTEXT);
    const errors = validateBaselineText(serializeBaseline(baseline));
    expect(errors.join('\n')).toContain('secret-like content');
  });
});

describe('baselineFromReport — explicit projection errors (never fabricated defaults)', () => {
  it('throws when finding_identity is missing', () => {
    const finding = reportFinding();
    delete finding.finding_identity;
    expect(() => baselineFromReport(minimalReport({ ruleResults: [finding] }), CONTEXT)).toThrow(BaselineError);
  });

  it('throws when a resolved identity lacks finding_id and when an ambiguous one carries it', () => {
    const resolved = reportFinding();
    delete (resolved.finding_identity as Record<string, unknown>).finding_id;
    expect(() => baselineFromReport(minimalReport({ ruleResults: [resolved] }), CONTEXT)).toThrow(
      /resolved finding_identity requires finding_id/,
    );

    const ambiguous = reportFinding({ identityStatus: 'ambiguous' });
    (ambiguous.finding_identity as Record<string, unknown>).finding_id = CART_FINDING_ID;
    expect(() => baselineFromReport(minimalReport({ ruleResults: [ambiguous] }), CONTEXT)).toThrow(
      /ambiguous finding_identity must not carry finding_id/,
    );
  });

  it('throws when the report lacks required context instead of inventing a default', () => {
    const report = minimalReport();
    delete report.config;
    expect(() => baselineFromReport(report, CONTEXT)).toThrow(BaselineError);

    const noResults = minimalReport();
    delete noResults.ruleResults;
    expect(() => baselineFromReport(noResults, CONTEXT)).toThrow(/ruleResults must be an array/);

    const noFindingsEvidence = reportFinding({ evidenceRefs: ['missing:evidence_id'] });
    const baseline = baselineFromReport(minimalReport({ ruleResults: [noFindingsEvidence] }), CONTEXT);
    // Unresolved evidence refs are dropped, never invented.
    expect(baseline.findings[0].evidence).toEqual([]);
  });

  it('throws for a report test path outside the working directory (non-portable)', () => {
    expect(() => baselineFromReport(minimalReport({ test: { file: '/etc/passwd' } }), CONTEXT)).toThrow(
      /non-portable path/,
    );
  });
});
