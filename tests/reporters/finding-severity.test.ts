/**
 * Per-finding severity serialization (WP3 task 4; contract §3.3 gap (c); R10
 * one rule, two severities).
 *
 * Pins the present-only discipline on BOTH reporters:
 *   - a finding carrying the severity field serializes it;
 *   - a finding without it serializes WITHOUT the key (never null, never '');
 *   - SARIF rule-level severity (tool.driver.rules[].properties.severity) is
 *     UNCHANGED — severity rides on each result's properties bag only.
 */

import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { evaluateRule } from '../../src/core/evaluation';
import {
  Availability,
  CollectionStatus,
  EvidenceRecord,
  NondeterminismSignal,
  Provenance,
} from '../../src/core/evidence';
import { toJson } from '../../src/reporters/json';
import { toSarif } from '../../src/reporters/sarif';
import { CT_DET_001 } from '../../src/rules/ct-det-001';

function record(signals?: NondeterminismSignal[]): EvidenceRecord {
  const rec: EvidenceRecord = {
    type: 'assertion_count',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: CollectionStatus.COMPLETE,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-be'],
    },
  };
  if (signals !== undefined) {
    rec.nondeterminism_signal = signals;
  }
  return rec;
}

function analysis(signals?: NondeterminismSignal[]): AnalysisOutput {
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record(signals) },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

const HIGH: NondeterminismSignal = {
  tier: 'high-confidence',
  signal_kind: 'unseeded_randomness',
  api: 'Math.random',
  exempt: false,
  exemption_decidable: true,
};

const INFO: NondeterminismSignal = {
  tier: 'informational',
  signal_kind: 'timing_wait',
  api: 'setTimeout',
  exempt: false,
  exemption_decidable: true,
};

function jsonFinding(signals?: NondeterminismSignal[]): Record<string, unknown> {
  const out = analysis(signals);
  const json = JSON.parse(toJson(out, evaluateRule(CT_DET_001, out))) as Record<string, any>;
  return json.ruleResults[0] as Record<string, unknown>;
}

function sarifLog(signals?: NondeterminismSignal[]): Record<string, any> {
  const out = analysis(signals);
  return JSON.parse(toSarif(out, evaluateRule(CT_DET_001, out), CT_DET_001, '2.13.0')) as Record<string, any>;
}

describe('per-finding severity serialization — JSON reporter (present-only)', () => {
  it('an informational-tier PASS finding serializes severity "info"', () => {
    expect(jsonFinding([INFO]).severity).toBe('info');
  });

  it('a high-confidence FAIL finding serializes severity "warning"', () => {
    expect(jsonFinding([HIGH]).severity).toBe('warning');
  });

  it('a finding without the carrier serializes WITHOUT the key (absent, never null)', () => {
    const finding = jsonFinding(undefined);
    expect(finding).not.toHaveProperty('severity');
    expect('severity' in finding).toBe(false);
  });
});

describe('per-finding severity serialization — SARIF reporter (per-finding only)', () => {
  it('result properties carry the per-finding severity when present', () => {
    expect(sarifLog([HIGH]).runs[0].results[0].properties.severity).toBe('warning');
    expect(sarifLog([INFO]).runs[0].results[0].properties.severity).toBe('info');
  });

  it('result properties OMIT severity when the finding carries none', () => {
    const result = sarifLog(undefined).runs[0].results[0];
    expect(result.properties).not.toHaveProperty('severity');
    expect('severity' in result.properties).toBe(false);
  });

  it('rule-level severity on the driver descriptor is UNCHANGED (rule-level stays warning for both tiers)', () => {
    // R10: the driver declares ONE severity (the rule's); the tier lives on the
    // individual result. Both runs must see the same descriptor severity.
    expect(sarifLog([HIGH]).runs[0].tool.driver.rules[0].properties.severity).toBe('warning');
    expect(sarifLog([INFO]).runs[0].tool.driver.rules[0].properties.severity).toBe('warning');
  });
});
