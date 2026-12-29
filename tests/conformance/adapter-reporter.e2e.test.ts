/**
 * P5.3 — adapter→reporter end-to-end conformance (roadmap §5.5, §5.9).
 *
 * Drives the real CLI pipeline per adapter declaration: registry dispatch →
 * adapter.collectAnalysis → shared engine → JSON/SARIF reporters → schema
 * validation. Unsupported-syntax, partial and failed collection must surface
 * explicit states in the report, never a reassuring PASS.
 */

import { RuleResult } from '../../src/core/result';
import { SARIF_LEVEL_BY_RESULT, type SarifLevel } from '../../src/reporters/sarif';
import { AnalysisStatus, Completeness } from '../../src/core/analysis';
import {
  ADAPTER_DECLARATIONS,
  UNIT_RULE_IDS,
  createConformanceRuleRegistry,
  reportPipeline,
  resolveCliDispatch,
  resolveFixtureAdapter,
  validateReportSchema,
  validateSarifSchema,
} from './shared';
import type { CapabilityName } from './shared';

jest.setTimeout(120_000);

const ruleRegistry = createConformanceRuleRegistry();

type Report = Record<string, any>;

function probeFor(adapterId: string, capability: CapabilityName, probeIndex = 0) {
  const decl = ADAPTER_DECLARATIONS.find((d) => d.adapterId === adapterId);
  if (decl === undefined) throw new Error(`no declaration for ${adapterId}`);
  const entry = decl.capabilities[capability];
  const probe = entry.probes[probeIndex];
  if (probe === undefined) throw new Error(`no probe ${probeIndex} for ${adapterId}/${capability}`);
  return probe;
}

function pipelineFor(adapterId: string, probeIndex = 0, capability: CapabilityName = 'discovery') {
  const probe = probeFor(adapterId, capability, probeIndex);
  return { probe, pipeline: reportPipeline(probe, ruleRegistry) };
}

for (const decl of ADAPTER_DECLARATIONS) {
  describe(`P5.3 adapter→reporter E2E — ${decl.adapterId}`, () => {
    it('registry dispatch resolves the declared adapter and the report validates against schema 0.6', () => {
      const probe = decl.capabilities.discovery.probes[0];
      const resolution = resolveFixtureAdapter(probe.source);
      expect(resolution.adapterId).toBe(decl.adapterId);
      expect(resolution.decidedBy).toBe('extension');

      // CLI dispatch uses cwd-relative manifest checks (src/cli.ts resolveAnalysisAdapter);
      // the report's decidedBy must agree with that same real-fs dispatch.
      const cliDispatch = resolveCliDispatch(probe.source);
      expect(cliDispatch.adapterId).toBe(decl.adapterId);

      const { pipeline } = pipelineFor(decl.adapterId);
      const report = pipeline.report;

      expect(validateReportSchema(report)).toEqual([]);
      expect(report.schemaVersion).toBe('0.6');
      expect(report.adapter).toBe(decl.adapterId);
      expect(report.decidedBy).toBe(cliDispatch.decidedBy);
      expect(report.analysisStatus).toBe(AnalysisStatus.SUCCESS);
      expect(report.evaluationStatus).toBe('EVALUATED');
      expect(report.completeness).toBe(Completeness.COMPLETE);
      expect(report.testResults.length).toBe(probe.expectDeclarations);
      expect(report.testResults.length).toBeGreaterThan(0);
      for (const ruleId of UNIT_RULE_IDS) {
        expect(report.ruleResults.some((r: Report) => r.rule_id === ruleId)).toBe(true);
      }
      expect(report.summary.total).toBe(report.ruleResults.length);
      expect(
        report.summary.pass + report.summary.fail + report.summary.indeterminate + report.summary.not_applicable,
      ).toBe(report.summary.total);
      // Evidence provenance survives serialization.
      for (const record of Object.values(report.evidence) as Report[]) {
        expect(record.source).toBe(decl.adapterId);
        expect(record.collector_version).toBe('0.1.0');
        expect(record.provenance).toBeTruthy();
        expect(record.availability).toBeTruthy();
      }
    });

    it('collector→reporter output is byte-deterministic (JSON and SARIF)', () => {
      const probe = decl.capabilities['deterministic-output'].probes[0];
      const first = reportPipeline(probe, ruleRegistry);
      const second = reportPipeline(probe, ruleRegistry);
      expect(second.json).toBe(first.json);
      expect(second.sarif).toBe(first.sarif);
      expect(second.exitCodeJson).toBe(first.exitCodeJson);
      expect(validateReportSchema(first.report)).toEqual([]);
      expect(validateSarifSchema(first.sarifReport)).toEqual([]);
    });

    it('SARIF mirrors the JSON findings and level mapping (no independent verdicts)', () => {
      const { pipeline } = pipelineFor(decl.adapterId);
      const report = pipeline.report;
      const sarif = pipeline.sarifReport as { runs: Array<Record<string, any>> };
      expect(validateSarifSchema(sarif)).toEqual([]);
      expect(sarif.runs.length).toBe(UNIT_RULE_IDS.length);
      for (const run of sarif.runs) {
        const ruleId = run.tool.driver.rules[0].id as string;
        expect(UNIT_RULE_IDS).toContain(ruleId);
        const jsonFindings = report.ruleResults.filter((r: Report) => r.rule_id === ruleId);
        expect(run.properties.analysisStatus).toBe(report.analysisStatus);
        expect(run.results.length).toBe(jsonFindings.length);
        for (const result of run.results) {
          expect(result.level).toBe(SARIF_LEVEL_BY_RESULT[result.properties.result as RuleResult] as SarifLevel);
        }
      }
    });

    it('unsupported-syntax probe reports explicit non-pass states (no reassuring PASS)', () => {
      const { pipeline } = pipelineFor(decl.adapterId, 0, 'unsupported-syntax');
      const report = pipeline.report;
      expect(validateReportSchema(report)).toEqual([]);
      expect(report.analysisStatus).toBe(AnalysisStatus.SUCCESS);
      expect(report.completeness).toBe(Completeness.INCOMPLETE);
      expect(report.evaluationStatus).toBe('EVALUATED');

      const ctInt001 = report.ruleResults.filter((r: Report) => r.rule_id === 'CT-INT-001');
      expect(ctInt001.length).toBeGreaterThan(0);
      for (const finding of ctInt001) {
        expect(finding.result).toBe(RuleResult.INDETERMINATE);
        expect(finding.result).not.toBe(RuleResult.PASS);
      }
      expect(report.summary.pass).toBeLessThan(report.summary.total);

      // The serialized evidence carries the explicit gap/unknown state + reason.
      const ac = (report.testResults[0]?.evidence ?? {}).assertion_count as Report | undefined;
      expect(ac).toBeDefined();
      expect(ac?.availability === 'UNKNOWN' || ac?.coverage?.status === 'PARTIAL').toBe(true);
      expect(typeof ac?.reason).toBe('string');
      expect((ac?.reason as string).length).toBeGreaterThan(0);
    });

    it('partial collection probe reports incomplete analysis with INDETERMINATE verdict', () => {
      const { pipeline } = pipelineFor(decl.adapterId, 0, 'partial-failed-collection');
      const report = pipeline.report;
      expect(validateReportSchema(report)).toEqual([]);
      expect(report.completeness).toBe(Completeness.INCOMPLETE);
      expect(report.evaluationStatus).toBe('EVALUATED');
      const ctInt001 = report.ruleResults.filter((r: Report) => r.rule_id === 'CT-INT-001');
      expect(ctInt001.length).toBeGreaterThan(0);
      for (const finding of ctInt001) expect(finding.result).toBe(RuleResult.INDETERMINATE);
      // At least one finding is not a pass, and the report never claims all-clear.
      expect(report.summary.pass).toBeLessThan(report.summary.total);
    });

    it('failed collection probes report FAILED with no verdict (never PASS)', () => {
      const errorProbes = decl.capabilities['error-reporting'].probes;
      expect(errorProbes.length).toBeGreaterThan(0);
      for (const probe of errorProbes) {
        const pipeline = reportPipeline(probe, ruleRegistry);
        const report = pipeline.report;
        expect(validateReportSchema(report)).toEqual([]);
        expect(probe.expectStatus).toBe(AnalysisStatus.FAILED);
        expect(report.adapter).toBe(decl.adapterId);
        expect(report.analysisStatus).toBe(AnalysisStatus.FAILED);
        expect(report.evaluationStatus).toBe('FAILED');
        expect(report.completeness).toBe(Completeness.INCOMPLETE);
        expect(report.ruleResults).toEqual([]);
        expect(report.summary.pass).toBe(0);
        expect(report.summary.failed).toBeGreaterThan(0);
        expect(pipeline.exitCodeJson).toBe(2);
        const sarif = pipeline.sarifReport as { runs: Array<Record<string, any>> };
        expect(validateSarifSchema(sarif)).toEqual([]);
        for (const run of sarif.runs) {
          expect(run.properties.analysisStatus).toBe(AnalysisStatus.FAILED);
          expect(run.properties.evaluationStatus).toBe('FAILED');
          expect(run.results).toEqual([]);
        }
        const ac = report.evidence.assertion_count as Report | undefined;
        expect(ac?.availability).toBe('UNKNOWN');
        expect(typeof ac?.reason).toBe('string');
        expect((ac?.reason as string).length).toBeGreaterThan(0);
      }
    });

    const coverageEntry = decl.capabilities['coverage-ingestion'];
    if (coverageEntry.state === 'supported' || coverageEntry.state === 'partial') {
      it('coverage ingestion probe surfaces EXTERNAL line_coverage in the report', () => {
        const probe = coverageEntry.probes[0];
        const pipeline = reportPipeline(probe, ruleRegistry);
        expect(validateReportSchema(pipeline.report)).toEqual([]);
        const lc = pipeline.report.evidence.line_coverage as Report | undefined;
        expect(lc).toBeDefined();
        expect(lc?.availability).toBe('KNOWN');
        expect(lc?.provenance).toBe('EXTERNAL');
        expect(lc?.provider).toBeTruthy();
      });
    } else {
      it('coverage-ingestion declared non-supported: pipeline emits explicit UNKNOWN/UNAVAILABLE line_coverage (never zero)', () => {
        const probe = coverageEntry.probes[0];
        const pipeline = reportPipeline(probe, ruleRegistry);
        expect(validateReportSchema(pipeline.report)).toEqual([]);
        // The adapter itself ignores coverageReport (declared unsupported); the
        // CLI's core provider still emits an explicit unknown record for an
        // unmapped report rather than fabricating a zero.
        const lc = pipeline.report.evidence.line_coverage as Report | undefined;
        expect(lc).toBeDefined();
        expect(lc?.availability).toBe('UNKNOWN');
        expect(lc?.coverage?.status).toBe('UNAVAILABLE');
        expect(lc?.value ?? null).toBeNull();
        expect(lc?.value).not.toBe(0);
        expect(typeof lc?.reason).toBe('string');
        expect((lc?.reason as string).length).toBeGreaterThan(0);
      });
    }

    const mockEntry = decl.capabilities['mock-interception'];
    if (mockEntry.state === 'supported' || mockEntry.state === 'partial') {
      it('mock-interception probe surfaces the mock signal in the serialized report', () => {
        const probe = mockEntry.probes[0];
        const pipeline = reportPipeline(probe, ruleRegistry);
        expect(validateReportSchema(pipeline.report)).toEqual([]);
        const scopes: Report[] = [
          pipeline.report.evidence,
          ...(pipeline.report.testResults ?? []).map((t: Report) => t.evidence),
        ];
        const signals = scopes
          .map((evidence) => evidence.mock_interception_unverified as Report | undefined)
          .filter((record): record is Report => record !== undefined);
        expect(signals.length).toBeGreaterThan(0);
        expect(signals.some((record) => typeof record.value === 'number' && record.value > 0)).toBe(true);
      });
    }

    const mutationEntry = decl.capabilities['mutation-ingestion'];
    if (mutationEntry.state === 'supported' || mutationEntry.state === 'partial') {
      it('mutation-ingestion probe serializes mutation_score as explicit UNKNOWN/UNAVAILABLE (never zero)', () => {
        const probe = mutationEntry.probes[0];
        const pipeline = reportPipeline(probe, ruleRegistry);
        expect(validateReportSchema(pipeline.report)).toEqual([]);
        const ms = pipeline.report.evidence.mutation_score as Report | undefined;
        expect(ms).toBeDefined();
        expect(ms?.availability).toBe('UNKNOWN');
        expect(ms?.coverage?.status).toBe('UNAVAILABLE');
        expect(ms?.value ?? null).toBeNull();
        expect(ms?.value).not.toBe(0);
      });
    } else {
      it('mutation-ingestion declared non-supported: report carries no mutation_score', () => {
        const probe = decl.capabilities['mutation-ingestion'].probes[0];
        const pipeline = reportPipeline(probe, ruleRegistry);
        expect(validateReportSchema(pipeline.report)).toEqual([]);
        expect(pipeline.report.evidence).not.toHaveProperty('mutation_score');
      });
    }
  });
}
