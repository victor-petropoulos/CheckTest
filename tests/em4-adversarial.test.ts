/** WP1.4 EM-4 adversarial evidence tests (sidecar-driven). */
import { execFileSync } from 'child_process';
import { join } from 'path';
import { readFileSync } from 'fs';

import { main } from '../src/cli';
import { evaluateRule } from '../src/core/evaluation';
import { CT_COV_001 } from '../src/rules/ct-cov-001';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../src/core/analysis';
import { Availability, CollectionStatus, EvidenceConflict, Provenance } from '../src/core/evidence';
/** Owner ruling 2026-11-27 (jev Q6, jev/record/checktest-p1-open-decisions-2026-11-27.md):
 * 'live-head' in a sidecar --source-revision resolves to the current `git rev-parse HEAD`
 * at test time, so freshness-pinned fixtures never go stale across commits. em-stale
 * deliberately keeps its never-matching '0000000' pin. */
export const LIVE_HEAD_SENTINEL = 'live-head';

export function resolveLiveHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

/** Replace the 'live-head' sentinel after the literal --source-revision flag. */
export function resolveFlags(flags: string[]): string[] {
  const out = [...flags];
  for (let i = 0; i < out.length - 1; i++) {
    if (out[i] === '--source-revision' && out[i + 1] === LIVE_HEAD_SENTINEL) out[i + 1] = resolveLiveHead();
  }
  return out;
}

const CLASSES = [
  'em-stale',
  'em-incomplete',
  'em-malformed',
  'em-missing',
  'em-plausible-but-unattributable',
  'em-unsupported-syntax',
];

let stdout = '';
let stdoutSpy: jest.SpyInstance;

beforeEach(() => {
  stdout = '';
  stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    return true;
  });
});

afterEach(() => {
  stdoutSpy.mockRestore();
});

describe('EM-4 adversarial evidence', () => {
  for (const cls of CLASSES) {
    it(cls, () => {
      const sidecar = JSON.parse(readFileSync(join(__dirname, 'fixtures', cls, 'sample.expected.json'), 'utf8'));
      stdout = '';
      main(resolveFlags(sidecar.cliArgs.flags));
      // keep paths as-is relative to repo root (jest runs from repo root)
      const r = JSON.parse(stdout.trim());
      expect(r.summary.indeterminate).toBe(sidecar.expectedSummary.indeterminate);
      const lc = r.evidence?.line_coverage ?? r.evidence?.assertion_count;
      if (sidecar.expectedEvidence.value !== undefined && sidecar.expectedEvidence.value !== null) {
        expect(lc?.value).toEqual(sidecar.expectedEvidence.value);
      } else if (sidecar.expectedEvidence.value === null) {
        expect(lc?.value).toBeNull();
      }
      if (sidecar.expectedEvidence.availability) expect(lc?.availability).toBe(sidecar.expectedEvidence.availability);
      if (sidecar.expectedEvidence.coverageStatus)
        expect(lc?.coverage?.status).toBe(sidecar.expectedEvidence.coverageStatus);
      if (sidecar.expectedEvidence.evidenceStrength)
        expect(lc?.evidenceStrength).toBe(sidecar.expectedEvidence.evidenceStrength);
      for (const sub of sidecar.reasonContains ?? []) {
        expect(lc?.reason ?? '').toContain(sub);
      }
    });
  }

  it('pin: absent required evidence (evaluation.ts step-4 reason pair)', () => {
    main(
      resolveFlags([
        '--test',
        'tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts',
        '--type',
        'UNIT',
        '--rule',
        'CT-COV-001',
        '--source-revision',
        'live-head',
      ]),
    );
    const r = JSON.parse(stdout.trim());
    const finding = r.ruleResults?.[0] ?? r.testResults?.[0]?.ruleResults?.[0];
    expect(finding.result).toBe('INDETERMINATE');
    expect(finding.reason).toBe("CT-COV-001: required evidence 'line_coverage' is absent from the analysis envelope");
  });

  it('pin: conflicting evidence reason pair (shipped rule)', () => {
    const conflicts: EvidenceConflict[] = [
      { value: 2, source: 'regex-stub', provenance: Provenance.DERIVED, collector_version: '0.0.0' },
    ];
    const env: AnalysisOutput = {
      subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
      analysis: {
        status: AnalysisStatus.SUCCESS,
        completeness: Completeness.COMPLETE,
        scope: 'test-body',
        test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
      },
      evidence: {
        line_coverage: {
          type: 'line_coverage',
          value: 1,
          availability: Availability.KNOWN,
          provenance: Provenance.EXTERNAL,
          source: 'coverage',
          collector_version: '1.0.0',
          scope: 'test-body',
          coverage: { status: CollectionStatus.COMPLETE, supported_frameworks: [], supported_assertion_forms: [] },
          conflicts,
        },
      },
      capabilities: { line_coverage: CapabilityStatus.AVAILABLE },
    };
    const { finding } = evaluateRule(CT_COV_001, env);
    expect(finding?.result).toBe('INDETERMINATE');
    expect(finding?.reason).toBe("CT-COV-001: conflicting evidence for 'line_coverage' (1 recorded value(s))");
  });
});
