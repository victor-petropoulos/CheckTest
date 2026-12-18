/**
 * Shared test helpers for the baseline suite (P3.2). Not a test file — the
 * `*.test.ts` suffix is what jest collects.
 *
 * `minimalReport()` is a hand-built check report shape (schemaVersion 0.6) that
 * satisfies every field `baselineFromReport` reads, so projection, validation,
 * and CLI tests do not depend on an analysis run unless the test is about the
 * CLI integration path itself.
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { baselineFromReport, type Baseline, type BaselineRule } from '../../src/baseline';

export const FIXED_TIMESTAMP = '2026-12-17T12:00:00.000Z';
export const FIXED_FINGERPRINT = `sha256:${'0'.repeat(64)}`;
export const CART_FILE = 'tests/unit/cart.test.ts';
export const CART_EVIDENCE_ID = 'tests/unit/cart.test.ts#it@12:0:assertion_count';
export const CART_FINDING_ID = 'v1|CT-INT-001|tests%2Funit%2Fcart.test.ts|jest|it||adds%20item|';

export interface ReportFindingInput {
  ruleId?: string;
  ruleVersion?: string;
  ruleStatus?: string;
  result?: string;
  findingId?: string;
  identityStatus?: 'resolved' | 'ambiguous';
  file?: string;
  evidenceRefs?: string[];
  reasonCode?: string;
}

/** One `ruleResults[]` entry carrying the P2.4/P2.5 provenance keys. */
export function reportFinding(input: ReportFindingInput = {}): Record<string, unknown> {
  const ruleId = input.ruleId ?? 'CT-INT-001';
  const file = input.file ?? CART_FILE;
  const identityStatus = input.identityStatus ?? 'resolved';
  const identity: Record<string, unknown> = {
    ...(identityStatus === 'resolved' ? { finding_id: input.findingId ?? CART_FINDING_ID } : {}),
    status: identityStatus,
    basis: 'declaration',
    confidence: 'medium',
    subject: { file, framework: 'jest', kind: 'it', name: 'adds item' },
  };
  return {
    rule_id: ruleId,
    ruleVersion: input.ruleVersion ?? '1.0',
    ruleStatus: input.ruleStatus ?? 'active',
    result: input.result ?? 'FAIL',
    finding_identity: identity,
    completeness: 'COMPLETE',
    evaluation: {
      applicability: 'APPLICABLE',
      sufficiency: 'SUFFICIENT',
      reason_code: input.reasonCode ?? 'ASSERTION_COUNT_ZERO',
    },
    evidence_refs: input.evidenceRefs ?? [CART_EVIDENCE_ID],
  };
}

/** Minimal check report (0.6 shape) accepted by `baselineFromReport`. */
export function minimalReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: '0.6',
    completeness: 'COMPLETE',
    test: { file: CART_FILE },
    test_type: { value: 'UNIT', source: 'EXPLICIT' },
    scope: 'test-body',
    capabilities: { assertion_forms: 'AVAILABLE', runtime_execution: 'UNAVAILABLE' },
    config: {
      fingerprint: FIXED_FINGERPRINT,
      summary: { rules: ['CT-INT-001'], type: 'UNIT', adapter: 'typescript-jest-adapter' },
    },
    adapter: 'typescript-jest-adapter',
    evidence: {
      assertion_count: {
        evidence_id: CART_EVIDENCE_ID,
        availability: 'KNOWN',
        provenance: 'DIRECT',
        origin: 'static_collector',
        collector_version: '0.1.0',
        evidenceStrength: 'EXECUTION_ESTABLISHED',
      },
    },
    ruleResults: [reportFinding()],
    ...overrides,
  };
}

export const DEFAULT_RULES: BaselineRule[] = [{ id: 'CT-INT-001', version: '1.0', status: 'active' }];

/** A valid baseline v1 object produced through the projection path. */
export function validBaseline(): Baseline {
  return baselineFromReport(minimalReport(), {
    checktestVersion: '2.8.0',
    timestamp: FIXED_TIMESTAMP,
    selectedRules: DEFAULT_RULES,
    adapterVersion: '0.1.0',
  });
}

/** Deep JSON clone for mutating a valid fixture without sharing state. */
export function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const tmpDirs: string[] = [];

/** Tracked temp directory (removed by `cleanupTmpDirs()` in `afterAll`). */
export function tmpDir(prefix = 'ct-baseline-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

export function cleanupTmpDirs(): void {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}
