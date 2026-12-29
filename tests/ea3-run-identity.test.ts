/**
 * EA-3 run identity (decision record jev/record/checktest-p2-ea3-field-run-identity-2026-11-27.md).
 * Determinism, revision honesty, and wire placement of the additive `run_identity` key.
 */

import { toJson } from '../src/reporters/json';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../src/core/evidence';
import { EvaluationResult, EvaluationStatus } from '../src/core/result';
import { createDefaultCheckRunner } from '../src/application/composition';
import { join } from 'path';

/** The real check pipeline over the composed built-in application. */
const runAnalysis = createDefaultCheckRunner();

const EVALUATION: EvaluationResult = { status: EvaluationStatus.EVALUATED, finding: null };

function makeAnalysis(opts: { file?: string; sourceRevision?: string; ruleId?: string }): AnalysisOutput {
  const record: EvidenceRecord = {
    coverage: { status: CollectionStatus.COMPLETE, supported_frameworks: [], supported_assertion_forms: [] },
    type: 'coverage',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test',
    collector_version: '0.0.0',
    scope: 'file',
    ...(opts.sourceRevision !== undefined ? { source_revision: opts.sourceRevision } : {}),
  };
  return {
    subject: {
      id: 's',
      name: 'sample',
      file: opts.file ?? 'sample.test.ts',
      language: 'typescript',
    },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { coverage: record },
    capabilities: { coverage: CapabilityStatus.AVAILABLE },
  };
}

function id(json: string): string {
  return (JSON.parse(json) as { run_identity: { id: string; revPinned: boolean } }).run_identity.id;
}

describe('EA-3 run_identity', () => {
  it('is deterministic and changes with rules and scope', () => {
    const a = makeAnalysis({});
    const base = id(toJson(a, EVALUATION, [], undefined, ['CT-INT-001']));
    expect(id(toJson(a, EVALUATION, [], undefined, ['CT-INT-001']))).toBe(base);
    expect(id(toJson(a, EVALUATION, [], undefined, ['CT-INT-002']))).not.toBe(base);
    expect(id(toJson(makeAnalysis({ file: 'other.test.ts' }), EVALUATION, [], undefined, ['CT-INT-001']))).not.toBe(
      base,
    );
  });

  it('reports revPinned honestly and always carries an id', () => {
    const pinned = JSON.parse(
      toJson(makeAnalysis({ sourceRevision: 'abc123' }), EVALUATION, [], undefined, ['CT-INT-001']),
    ) as {
      run_identity: { id: string; revPinned: boolean };
    };
    const unpinned = JSON.parse(toJson(makeAnalysis({}), EVALUATION, [], undefined, ['CT-INT-001'])) as {
      run_identity: { id: string; revPinned: boolean };
    };
    expect(pinned.run_identity.revPinned).toBe(true);
    expect(unpinned.run_identity.revPinned).toBe(false);
    expect(unpinned.run_identity.id).toMatch(/^run:[0-9a-f]{16}$/);
    expect(pinned.run_identity.id).not.toBe(unpinned.run_identity.id);
  });

  it('appears in --format json CLI bytes after schemaVersion', () => {
    const file = join(__dirname, 'fixtures', 'ct-int-001', 'case-24-vitest-standard', 'sample.test.ts');
    const raw = runAnalysis({ test: file, type: TestType.UNIT, rules: ['CT-INT-001'], format: 'json' }).report;
    const keys = Object.keys(JSON.parse(raw) as Record<string, unknown>);
    expect(keys[keys.indexOf('schemaVersion') + 1]).toBe('run_identity');
  });

  it('sits immediately after schemaVersion in the additive block', () => {
    const json = toJson(makeAnalysis({}), EVALUATION, [], undefined, ['CT-INT-001']);
    const keys = Object.keys(JSON.parse(json) as Record<string, unknown>);
    expect(keys[keys.indexOf('schemaVersion') + 1]).toBe('run_identity');
  });
});
