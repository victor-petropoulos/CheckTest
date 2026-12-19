/**
 * P6.2 concise Markdown summary reporter tests (docs/report-viewer-spec.md §7;
 * roadmap §6.7).
 *
 * The Markdown summary follows the same hierarchy and anti-patterns as the
 * HTML report: completeness + limitations first, no leading score, finding
 * counts by rule/outcome, baseline changes and policy disposition where
 * applicable. It is a summary, not a replacement for JSON/SARIF.
 */

import { escapeMarkdown, toMarkdown } from '../../src/reporters/markdown';
import { toJson } from '../../src/reporters/json';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestScopeResult,
  TestType,
} from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord, Provenance } from '../../src/core/evidence';
import { RuleMetadata } from '../../src/core/rule';
import { RuleResult } from '../../src/core/result';
import type { PolicyEvaluation } from '../../src/policy/types';
import type { ComparisonResult } from '../../src/baseline/compare';

const RULE: RuleMetadata = {
  id: 'CT-TEST-000',
  name: 'assertion-presence',
  category: 'integrity',
  description: 'A test should contain at least one executable assertion.',
  applies_to: [TestType.UNIT],
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  evaluation: { metric: 'assertion_count', pass_at_least: 1, fail_at_most: 0 },
  severity: 'error',
  status: 'active',
};

function makeRecord(value: number, availability = Availability.KNOWN): EvidenceRecord {
  return {
    type: 'assertion_count',
    value,
    availability,
    provenance: Provenance.DIRECT,
    source: 'typescript-jest-adapter',
    collector_version: '0.1.0',
    scope: 'test-body',
    coverage: {
      status: availability === Availability.KNOWN ? CollectionStatus.COMPLETE : CollectionStatus.PARTIAL,
      supported_frameworks: ['jest'],
      supported_assertion_forms: ['expect-to-be'],
    },
  };
}

function makeScope(line: number, name: string, value: number): TestScopeResult {
  return {
    test: { id: `sample.test.ts#it@${line}:0`, name, line, declaration: 'it' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: makeRecord(value) },
    declaration_gap: null,
  };
}

function makeAnalysis(tests?: TestScopeResult[], completeness = Completeness.COMPLETE): AnalysisOutput {
  return {
    subject: { id: 'sample.test.ts', name: 'sample.test.ts', file: 'src/sample.test.ts', language: 'typescript' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: makeRecord(1) },
    capabilities: { assertion_forms: CapabilityStatus.AVAILABLE },
    ...(tests !== undefined ? { tests } : {}),
  };
}

function reportFor(analysis: AnalysisOutput): Record<string, any> {
  const rule = RULE;
  return JSON.parse(
    toJson(analysis, evaluateRule(rule, analysis), evaluateTests(rule, analysis), undefined, [rule.id]),
  ) as Record<string, any>;
}

function expectOrder(text: string, needles: string[]): void {
  let previous = -1;
  for (const needle of needles) {
    const index = text.indexOf(needle);
    expect({ needle, found: index >= 0 }).toEqual({ needle, found: true });
    expect({ needle, afterPrevious: index > previous }).toEqual({ needle, afterPrevious: true });
    previous = index;
  }
}

describe('Markdown summary — hierarchy, content and anti-patterns', () => {
  const report = reportFor(makeAnalysis([makeScope(4, 'adds numbers', 1), makeScope(10, 'checks totals', 0)]));

  it('renders a concise Markdown summary with the hierarchy in order', () => {
    const md = toMarkdown({ report, rules: [RULE] });
    expect(md.startsWith('# CheckTest report')).toBe(true);
    expectOrder(md, ['Analysis completed', 'Scope', 'Limitations', 'Findings', 'Baseline changes', 'Policy action']);
  });

  it('shows completeness before findings and lists limitations before findings', () => {
    const incomplete = reportFor(makeAnalysis([makeScope(4, 'adds numbers', 1)], Completeness.INCOMPLETE));
    const md = toMarkdown({ report: incomplete, rules: [RULE] });
    const noticeAt = md.indexOf('INCOMPLETE');
    const findingsAt = md.indexOf('## 4. Findings');
    expect(noticeAt).toBeGreaterThanOrEqual(0);
    expect(noticeAt).toBeLessThan(findingsAt);
    expect(md).toContain('## 3. Limitations');
  });

  it('has no leading score and shows finding counts by rule and outcome', () => {
    const md = toMarkdown({ report, rules: [RULE] });
    expect(md).not.toMatch(/quality index|overall score|grade:/i);
    expect(md).toContain('CT-TEST-000');
    expect(md).toContain('PASS');
    expect(md).toContain('FAIL');
    expect(md).toContain('Outcome counts');
  });

  it('keeps policy disposition distinct from outcome, and absent policy is not CLEAR', () => {
    const absent = toMarkdown({ report, rules: [RULE] });
    const policyAbsent = absent.slice(absent.indexOf('## 7. Policy action'));
    expect(policyAbsent).toContain('Policy disposition not available');
    expect(policyAbsent).not.toMatch(/\bCLEAR\b/);
    expect(policyAbsent).not.toContain('PASS');

    const policy: PolicyEvaluation = {
      disposition: 'CLEAR',
      exitCode: 0,
      incompleteAnalysis: false,
      conditions: [],
    };
    const present = toMarkdown({ report, rules: [RULE], policy });
    const policyPresent = present.slice(present.indexOf('## 7. Policy action'));
    expect(policyPresent).toContain('CLEAR');
    expect(policyPresent).toContain('NOT a test outcome');
    expect(policyPresent).toContain('does not mean rule verdicts passed');
  });

  it('states no baseline supplied and renders a baseline comparison when present', () => {
    const absent = toMarkdown({ report, rules: [RULE] });
    expect(absent).toContain('No baseline supplied — no comparison performed.');

    const comparison = {
      status: 'COMPARABLE',
      comparability: { status: 'COMPARABLE', inputs: [], context: {}, blockingReasons: [], partialReasons: [] },
      counts: {
        new: 1,
        resolved: 1,
        persistent: 2,
        changed: 1,
        newly_indeterminate: 1,
        newly_applicable: 0,
        no_longer_applicable: 0,
        unmatched_ambiguous: 0,
        not_comparable: 0,
      },
      entries: [
        {
          category: 'changed',
          ruleId: 'CT-TEST-000',
          outcomeBefore: 'FAIL',
          outcomeAfter: 'INDETERMINATE',
          reasonCode: 'EVIDENCE_UNAVAILABLE',
          reason: 'evidence became unavailable',
        },
      ],
    } as unknown as ComparisonResult;
    const md = toMarkdown({
      report,
      rules: [RULE],
      baseline: { baselineRevision: 'rev-a', currentRevision: 'rev-b', result: comparison },
    });
    expect(md).toContain('rev-a');
    expect(md).toContain('rev-b');
    expect(md).toContain('newly indeterminate');
    expect(md).toContain('FAIL → INDETERMINATE');
  });

  it('escapes untrusted markdown content (no raw HTML, no HTML entities, newlines contained)', () => {
    const hostile = makeAnalysis([makeScope(4, 'PAYLOAD <script>alert(1)</script> | pipe\ninjected line', 1)]);
    const report = reportFor(hostile);
    report.ruleResults[0].description = '<img src=x onerror=alert(1)>';
    const md = toMarkdown({ report, rules: [RULE] });
    expect(md).not.toContain('<script>');
    expect(md).not.toContain('<img');
    expect(md).toContain('\\<script\\>');
    expect(md).not.toContain('&lt;');
    expect(md).toContain('| pipe injected line');
    expect(md).not.toContain('\\|');
    expect(md).not.toContain('pipe\ninjected line');
  });

  it('fails safely on malformed report shapes and is deterministic', () => {
    const bad = toMarkdown({ report: '{not json' });
    expect(bad).toContain('could not be rendered');
    expect(bad).not.toContain('## 4. Findings');

    const report = reportFor(makeAnalysis([makeScope(4, 'adds numbers', 1)]));
    expect(toMarkdown({ report, rules: [RULE] })).toBe(toMarkdown({ report, rules: [RULE] }));
  });
});

describe('Markdown summary — branch coverage for section renderers', () => {
  const base = (): Record<string, any> => reportFor(makeAnalysis([makeScope(4, 'adds numbers', 1)]));

  it('covers analysis status variants, missing identity and unlocatable files', () => {
    const unsupported = base();
    unsupported.completeness = 'NOT_APPLICABLE';
    unsupported.analysisStatus = 'UNSUPPORTED';
    unsupported.evaluationStatus = 'FAILED';
    unsupported.reasonCode = 'NO_ADAPTER_MATCHED';
    unsupported.reason = 'no adapter matched';
    delete unsupported.run_identity;
    delete unsupported.test;
    const md = toMarkdown({ report: unsupported });
    expect(md).toContain('NOT_APPLICABLE');
    expect(md).toContain('Analysis is UNSUPPORTED');
    expect(md).toContain('evaluationStatus FAILED');
    expect(md).toContain('NO_ADAPTER_MATCHED');
    expect(md).toContain('# CheckTest report — report');

    const failed = base();
    failed.analysisStatus = 'FAILED';
    failed.evaluationStatus = 'EVALUATED';
    failed.test = { file: '/outside/secret.test.ts' };
    delete failed.run_identity;
    const md2 = toMarkdown({ report: failed });
    expect(md2).toContain('Analysis is FAILED');
    expect(md2).toContain('- analyzed file: location unavailable');
    expect(md2).not.toContain('/outside/secret');

    const titled = base();
    delete titled.run_identity;
    const md3 = toMarkdown({ report: titled });
    expect(md3).toContain('src/sample.test.ts');
  });

  it('covers findings shape variants, rule breakdown names and empty reports', () => {
    const report: Record<string, any> = {
      analysisStatus: 'SUCCESS',
      evaluationStatus: 'EVALUATED',
      completeness: 'COMPLETE',
      test: { file: 'src/sample.test.ts' },
      testResults: [{ test: { id: 'sample.test.ts#it@4:0', name: 'named test' }, evidence: {} }],
      ruleResults: [
        { result: 'PASS', rule_id: 'Z-RULE', test_id: 'sample.test.ts#it@4:0', evaluation: { reason_code: 'OK' } },
        { result: 'N/A', rule_id: 'A-RULE', finding_identity: { subject: { file: 'src/other.test.ts' } } },
        { result: 'WEIRD', rule_id: 'Z-RULE', location: { file: 'src/third.test.ts' }, evaluation: {} },
      ],
    };
    const md = toMarkdown({ report, rules: [{ ...RULE, id: 'Z-RULE', name: 'z-rule' }] as any });
    expect(md).toContain('named test');
    expect(md).toContain('N/A 1');
    expect(md).toContain('(z-rule)');
    expect(md).not.toContain('A-RULE (');
    expect(md).toContain('reason code `not recorded`');

    const noFindings = toMarkdown({ report: { ...report, ruleResults: [], testResults: [] } });
    expect(noFindings).toContain('No findings recorded in this report.');
    expect(noFindings).toContain('rules evaluated: none recorded');
  });

  it('covers limitation sources including per-test evidence and finding limitations', () => {
    const report: Record<string, any> = {
      analysisStatus: 'FAILED',
      evaluationStatus: 'FAILED',
      completeness: 'INCOMPLETE',
      reasonCode: 'RUN_REASON',
      reason: 'why it failed',
      capabilities: { runtime_execution: 'UNAVAILABLE' },
      evidence: {
        known: { availability: 'KNOWN', coverage: { status: 'COMPLETE' }, value: 1 },
        unknown: { availability: 'UNKNOWN', coverage: { status: 'COMPLETE' } },
        partial: { availability: 'KNOWN', coverage: { status: 'PARTIAL' } },
        noted: { availability: 'KNOWN', coverage: { status: 'COMPLETE' }, reason: 'note here' },
      },
      testResults: [{ test: {}, evidence: { scoped: { availability: 'UNKNOWN' } } }],
      ruleResults: [
        {
          result: 'PASS',
          rule_id: 'R1',
          evaluation: {
            limitations: [{ kind: 'unavailable', reason_code: 'CODE', detail: 'detail text' }, { kind: 'partial' }],
          },
        },
      ],
    };
    const md = toMarkdown({ report });
    expect(md).toContain('RUN_REASON — why it failed');
    expect(md).toContain('capability runtime_execution: UNAVAILABLE');
    expect(md).toContain('evidence unknown: availability UNKNOWN');
    expect(md).toContain('evidence partial: availability KNOWN; coverage PARTIAL');
    expect(md).toContain('evidence noted: availability KNOWN; coverage COMPLETE — note here');
    expect(md).toContain('evidence scoped (test): availability UNKNOWN');
    expect(md).toContain('rule R1: unavailable (CODE) — detail text');
    expect(md).toContain('rule R1: partial');

    const clean = toMarkdown({
      report: {
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        ruleResults: [],
      },
    });
    expect(clean).toContain('No analysis limitations recorded.');
  });

  it('covers baseline not-comparable reasons and minimal comparable entries', () => {
    const notComparable = {
      status: 'NOT_COMPARABLE',
      comparability: {
        status: 'NOT_COMPARABLE',
        blockingReasons: ['config fingerprint differs'],
        partialReasons: [],
        inputs: [
          { input: 'config', state: 'compatible', code: 'OK', reason: 'same', details: [] },
          { input: 'coverage', state: 'incompatible', code: 'COV', reason: 'different', details: [] },
        ],
        context: {},
      },
      counts: {},
      entries: [],
    } as unknown as ComparisonResult;
    const md = toMarkdown({
      report: base(),
      baseline: { baselineRevision: 'rev-a', currentRevision: 'rev-b', result: notComparable },
    });
    expect(md).toContain('**not comparable**');
    expect(md).toContain('- config fingerprint differs');
    expect(md).toContain('- coverage: incompatible (COV) — different');
    expect(md).not.toContain('- config: compatible');

    const sparseNotComparable = {
      status: 'NOT_COMPARABLE',
      comparability: { status: 'NOT_COMPARABLE', context: {}, partialReasons: [] },
      counts: {},
      entries: [],
    } as unknown as ComparisonResult;
    const md2 = toMarkdown({
      report: base(),
      baseline: { result: sparseNotComparable },
    });
    expect(md2).toContain('**not comparable**');

    const minimal = {
      status: 'PARTIAL',
      comparability: { status: 'PARTIAL', inputs: [], context: {}, blockingReasons: [], partialReasons: [] },
      entries: [
        { category: 'new', reason: 'appeared' },
        { category: 'changed', outcomeAfter: 'INDETERMINATE', reason: 'changed only after' },
        { category: 'resolved', outcomeBefore: 'FAIL', reason: 'gone' },
      ],
    } as unknown as ComparisonResult;
    const md3 = toMarkdown({
      report: base(),
      baseline: { baselineRevision: 'rev-a', currentRevision: 'rev-b', result: minimal },
    });
    expect(md3).toContain('Comparison status: PARTIAL');
    expect(md3).toContain('| new | 0 |');
    expect(md3).toContain('- recorded — appeared');
    expect(md3).toContain('- INDETERMINATE — changed only after');
    expect(md3).toContain('- FAIL → recorded — gone');
  });

  it('renders prose limitations without HTML entities or backslash-escaped punctuation', () => {
    const reason =
      "framework 'jest' derived from bare-global test declarations and expect() usage; " +
      'supported form | 1 of 2 recognized assertion(s) have unestablished executability: expect(20).toBe(20)';
    const report: Record<string, any> = {
      analysisStatus: 'SUCCESS',
      evaluationStatus: 'EVALUATED',
      completeness: 'COMPLETE',
      evidence: {
        assertion_count: { availability: 'UNKNOWN', coverage: { status: 'PARTIAL' }, reason },
      },
      testResults: [
        {
          test: { id: 'sample.test.ts#it@5:0' },
          evidence: {
            assertion_count: {
              availability: 'UNKNOWN',
              coverage: { status: 'PARTIAL' },
              reason: '1 of 1 recognized assertion(s) have unestablished executability: expect(20).toBe(20)',
            },
          },
        },
      ],
      ruleResults: [
        {
          result: 'INDETERMINATE',
          rule_id: 'CT-INT-001',
          evaluation: {
            limitations: [
              {
                kind: 'partial',
                reason_code: 'EVIDENCE_INCOMPLETE',
                detail: 'coverage.status PARTIAL below required COMPLETE',
              },
            ],
          },
        },
      ],
    };
    const md = toMarkdown({ report });
    expect(md).not.toContain('&#39;');
    expect(md).not.toContain('&lt;');
    expect(md).toContain("framework 'jest'");
    expect(md).toContain('expect() usage');
    expect(md).toContain('expect(20).toBe(20)');
    expect(md).toContain('| 1 of 2 recognized assertion(s)');
    expect(md).toContain('evidence assertion_count (sample.test.ts#it@5:0): availability UNKNOWN');
    expect(md).toContain(
      'rule CT-INT-001: partial (EVIDENCE_INCOMPLETE) — coverage.status PARTIAL below required COMPLETE',
    );
    expect(md).not.toMatch(/\\[()]/);
  });

  it('keeps pipes escaped inside baseline table cells', () => {
    const comparison = {
      status: 'PARTIAL',
      comparability: { status: 'PARTIAL', inputs: [], context: {}, blockingReasons: [], partialReasons: [] },
      counts: { new: 'a|b' },
      entries: [],
    } as unknown as ComparisonResult;
    const md = toMarkdown({
      report: base(),
      baseline: { baselineRevision: 'rev-a', currentRevision: 'rev-b', result: comparison },
    });
    expect(md).toContain('| new | a\\|b |');
    expect(md).not.toContain('| new | a|b |');
  });

  it('covers policy conditions with exceptions, rules and incomplete analysis', () => {
    const policy: PolicyEvaluation = {
      disposition: 'BLOCKED',
      exitCode: 1,
      incompleteAnalysis: true,
      conditions: [
        {
          condition: 'new_failures',
          action: 'block',
          configuredAction: 'warn',
          count: 2,
          rules: ['CT-A', 'CT-B'],
          appliedExceptions: [
            { rule: 'CT-A', condition: 'new_failures', action: 'warn', reason: 'known' },
            { rule: 'CT-B', action: 'ignore', reason: 'accepted' },
          ],
        },
        {
          condition: 'not_applicable',
          action: 'ignore',
          configuredAction: 'ignore',
          count: 1,
          rules: [],
          appliedExceptions: [],
        },
      ],
    };
    const md = toMarkdown({ report: base(), policy });
    expect(md).toContain('**new_failures**: BLOCK — matching items: 2; rules: CT-A, CT-B; configured: WARN');
    expect(md).toContain('CT-A (new_failures) → WARN: known');
    expect(md).toContain('CT-B → IGNORE: accepted');
    expect(md).toContain('Incomplete analysis was disclosed to policy');
    expect(md).toContain('**not_applicable**: IGNORE — matching items: 1; configured: IGNORE');
  });

  it('escapes markdown syntax so untrusted text cannot inject images, links or HTML', () => {
    expect(escapeMarkdown('![x](https://evil.com)')).toBe('\\!\\[x\\](https://evil.com)');
    expect(escapeMarkdown('[x](javascript:alert(1))')).toBe('\\[x\\](javascript:alert(1))');
    expect(escapeMarkdown('a|b')).toBe('a|b');
    expect(escapeMarkdown('a|b', 'fallback')).toBe('a|b');
    expect(escapeMarkdown('<b>![x](y)</b>')).toBe('\\<b\\>\\!\\[x\\](y)\\</b\\>');

    const report = base();
    report.testResults[0].test.name = '![track](https://evil.com/p.gif)';
    report.ruleResults[0].evaluation = {
      ...report.ruleResults[0].evaluation,
      reason_code: '[click](javascript:alert(1))',
    };
    const md = toMarkdown({ report });
    expect(md).not.toContain('![track]');
    expect(md).not.toContain('[click](');
    expect(md).toContain('!\\[track\\]');
    expect(md).toContain('\\[click\\]');
  });

  it('escapes fallback values and rejects non-object report shapes', () => {
    expect(escapeMarkdown(undefined)).toBe('not recorded');
    expect(escapeMarkdown('a|b')).toBe('a|b');
    for (const bad of ['[]', 'null', '{"ruleResults":"oops"}']) {
      const md = toMarkdown({ report: bad });
      expect(md).toContain('could not be rendered');
      expect(md).not.toContain('## 4. Findings');
    }
  });
});
