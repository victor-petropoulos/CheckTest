/**
 * P6.2 HTML report reporter tests (docs/report-viewer-spec.md §1–§9;
 * roadmap §6.2/§6.3/§6.7/§6.8).
 *
 * The HTML reporter is presentation only: it renders the existing JSON report
 * envelope plus optional recorded policy/baseline results. These tests pin the
 * information hierarchy (§1), the nine finding fields in order (§2), source
 * navigation and reliability markers (§3), filtering data (§4), baseline and
 * policy sections shown distinctly (§5/§6), untrusted-content escaping and
 * path safety (§3/§7), the malformed-report fail-safe state, and large-report
 * partial detail (§8).
 */

import { toHtml, escapeHtml, repoRelativePath } from '../../src/reporters/html';
import { toJson, buildConfigContext } from '../../src/reporters/json';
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
  rationale: 'A test without an executable assertion verifies nothing.',
  limitations: 'Only recognized assertion forms are counted.',
  docsUrl: 'https://example.test/rules/CT-TEST-000',
  version: '1.0',
};

type RecordOverrides = Partial<EvidenceRecord>;

function makeRecord(overrides: RecordOverrides = {}): EvidenceRecord {
  return {
    type: 'assertion_count',
    value: 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'typescript-jest-adapter',
    collector_version: '0.1.0',
    scope: 'test-body',
    coverage: {
      status: CollectionStatus.COMPLETE,
      supported_frameworks: ['jest'],
      supported_assertion_forms: ['expect-to-be'],
    },
    location: { file: 'src/sample.test.ts', line: 12 },
    ...overrides,
  };
}

interface AnalysisOpts {
  file?: string;
  status?: AnalysisStatus;
  completeness?: Completeness;
  evidence?: Record<string, EvidenceRecord>;
  capabilities?: Record<string, CapabilityStatus>;
  tests?: TestScopeResult[];
}

function makeAnalysis(opts: AnalysisOpts = {}): AnalysisOutput {
  return {
    subject: {
      id: opts.file ?? 'src/sample.test.ts',
      name: 'sample.test.ts',
      file: opts.file ?? 'src/sample.test.ts',
      language: 'typescript',
      framework: 'jest',
    },
    analysis: {
      status: opts.status ?? AnalysisStatus.SUCCESS,
      completeness: opts.completeness ?? Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: opts.evidence ?? { assertion_count: makeRecord() },
    capabilities: opts.capabilities ?? {
      assertion_forms: CapabilityStatus.AVAILABLE,
      runtime_execution: CapabilityStatus.UNAVAILABLE,
    },
    adapter: 'typescript',
    decidedBy: 'extension',
    ...(opts.tests !== undefined ? { tests: opts.tests } : {}),
  };
}

function makeScope(line: number, name: string, record: EvidenceRecord): TestScopeResult {
  return {
    test: {
      id: `sample.test.ts#it@${line}:0`,
      name,
      line,
      declaration: 'it',
      framework: 'jest',
    },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record },
    declaration_gap: null,
  };
}

function buildReport(
  analysis: AnalysisOutput,
  rule: RuleMetadata = RULE,
  ruleParams: RuleMetadata[] = [rule],
): { report: Record<string, any>; rules: RuleMetadata[] } {
  const evaluation = evaluateRule(rule, analysis);
  const scopes = evaluateTests(rule, analysis);
  const json = toJson(analysis, evaluation, scopes, undefined, [rule.id], {
    repository: { id: 'repo-1', revision: 'rev-abc123' },
    config: buildConfigContext({ rules: [rule.id], type: TestType.UNIT, adapter: 'typescript', framework: 'jest' }),
  });
  const report = JSON.parse(json) as Record<string, any>;
  return { report, rules: ruleParams };
}

function render(report: Record<string, any>, rules: RuleMetadata[] = [RULE], extra: Record<string, unknown> = {}) {
  return toHtml({ report, rules, ...extra });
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

function section(html: string, id: string): string {
  const start = html.indexOf(`<section id="${id}"`);
  expect(start).toBeGreaterThanOrEqual(0);
  const next = html.indexOf('</section>', start);
  return html.slice(start, next);
}

function scriptBlock(html: string): { script: string; outside: string } {
  const match = /<script>([\s\S]*)<\/script>/.exec(html);
  expect(match).not.toBeNull();
  const full = (match as RegExpExecArray)[0];
  return { script: (match as RegExpExecArray)[1], outside: html.replace(full, '') };
}

function findingFieldsBlock(html: string): string {
  const match = /<dl class="finding-fields">([\s\S]*?)<\/dl>/.exec(html);
  expect(match).not.toBeNull();
  return (match as RegExpExecArray)[1];
}

describe('HTML report — offline artifact and information hierarchy (§1, §7)', () => {
  const { report } = buildReport(makeAnalysis());

  it('renders a self-contained offline HTML document with no network references', () => {
    const html = render(report);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('<meta charset="utf-8">');
    expect(html).toContain('<meta name="viewport"');
    expect(html).not.toMatch(/<script[^>]+src=/);
    expect(html).not.toMatch(/<link[^>]+href=/);
    expect(html).not.toMatch(/src="https?:\/\//);
    expect(html).not.toMatch(/href="https?:\/\//);
    expect(html).not.toContain('XMLHttpRequest');
    expect(html).not.toContain('fetch(');
    expect(html).not.toContain('sendBeacon');
    expect(html).not.toContain('WebSocket');
    // Only the generator's own static script is present.
    const scripts = html.match(/<script>/g) ?? [];
    expect(scripts.length).toBeLessThanOrEqual(1);
  });

  it('orders the seven hierarchy sections top to bottom', () => {
    const html = render(report);
    expectOrder(html, [
      '>1. Analysis completed</h2>',
      '>2. Scope</h2>',
      '>3. Limitations</h2>',
      '>4. Findings</h2>',
      '>5. Evidence</h2>',
      '>6. Baseline changes</h2>',
      '>7. Policy action</h2>',
    ]);
  });

  it('uses one h1, semantic landmarks and a skip-to-findings link', () => {
    const html = render(report);
    expect(html.match(/<h1[\s>]/g) ?? []).toHaveLength(1);
    expect(html).toContain('<header');
    expect(html).toContain('<main');
    expect(html).toContain('<footer');
    expect(html).toContain('href="#section-findings"');
    expect(html).toContain('Skip to findings');
  });

  it('has no leading score and places outcome counts inside findings', () => {
    const html = render(report);
    expect(html).not.toMatch(/quality index|overall score|grade:/i);
    const findingsAt = html.indexOf('id="section-findings"');
    const countsAt = html.indexOf('Outcome counts');
    expect(findingsAt).toBeGreaterThanOrEqual(0);
    expect(countsAt).toBeGreaterThan(findingsAt);
    expect(html).not.toMatch(/<meter|<progress/);
  });

  it('states the sensitive-artifact footer (§7)', () => {
    const html = render(report);
    const footer = html.slice(html.indexOf('<footer'));
    expect(footer).toContain('file paths');
    expect(footer).toContain('test names');
    expect(footer).toContain('not uploaded');
  });

  it('presents an INCOMPLETE analysis before findings and lists limitations first', () => {
    const incompleteAnalysis = makeAnalysis({
      completeness: Completeness.INCOMPLETE,
      evidence: {
        assertion_count: makeRecord({
          value: undefined,
          availability: Availability.UNKNOWN,
          coverage: {
            status: CollectionStatus.PARTIAL,
            supported_frameworks: ['jest'],
            supported_assertion_forms: ['expect-to-be'],
          },
          reason: 'partial collection: unresolved helper call',
        }),
      },
    });
    const { report: incompleteReport } = buildReport(incompleteAnalysis);
    const html = render(incompleteReport);
    const noticeAt = html.indexOf('Analysis is INCOMPLETE');
    const limitationsAt = html.indexOf('id="section-limitations"');
    const findingsAt = html.indexOf('id="section-findings"');
    expect(noticeAt).toBeGreaterThanOrEqual(0);
    expect(noticeAt).toBeLessThan(limitationsAt);
    expect(limitationsAt).toBeLessThan(findingsAt);
    // limitations are visible content, not inside a closed disclosure
    const limitationsSection = section(html, 'section-limitations');
    expect(limitationsSection).not.toContain('<details');
    expect(limitationsSection).toContain('partial collection: unresolved helper call');
    expect(limitationsSection).toContain('coverage PARTIAL');
  });

  it('shows a no-adapter envelope reason code in analysis completed', () => {
    const envelope = {
      kind: 'check',
      schemaVersion: '0.6',
      analysisStatus: 'UNSUPPORTED',
      evaluationStatus: 'FAILED',
      completeness: 'NOT_APPLICABLE',
      reasonCode: 'NO_ADAPTER_MATCHED',
      reason: 'no adapter matched for sample.rs',
      test: { file: 'sample.rs' },
      ruleResults: [],
      testResults: [],
      summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
    };
    const html = toHtml({ report: envelope });
    const analysisSection = section(html, 'section-analysis');
    expect(analysisSection).toContain('NO_ADAPTER_MATCHED');
    expect(analysisSection).toContain('no adapter matched for sample.rs');
    expect(html.indexOf('Analysis is UNSUPPORTED')).toBeLessThan(html.indexOf('id="section-findings"'));
  });
});

describe('HTML report — finding detail: the nine fields in order (§2, §6.4)', () => {
  const { report } = buildReport(makeAnalysis());

  it('shows all nine finding fields in the spec order with exact labels', () => {
    const html = render(report);
    const fields = findingFieldsBlock(html);
    expectOrder(fields, [
      'Rule name and ID',
      'Outcome',
      'Subject',
      'Evidence observed',
      'Evidence not available',
      'Reason code',
      'Rule-specific explanation',
      'Provenance',
      'Relevant limitations',
    ]);
  });

  it('renders rule name and id, verbatim rule-authored explanation and reason code meaning', () => {
    const html = render(report);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('assertion-presence');
    expect(fields).toContain('CT-TEST-000');
    expect(fields).toContain('A test should contain at least one executable assertion.');
    expect(fields).toContain('A test without an executable assertion verifies nothing.');
    expect(fields).toContain('Only recognized assertion forms are counted.');
    expect(fields).toContain('THRESHOLD_SATISFIED');
    expect(fields).toContain('pass_at_least');
    // docsUrl is a provenance datum, never an offline link
    expect(fields).not.toMatch(/<a[^>]+example\.test/);
  });

  it('shows evidence observed with availability, coverage and provenance labels', () => {
    const html = render(report);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('assertion_count');
    expect(fields).toContain('KNOWN');
    expect(fields).toContain('DIRECT');
    expect(fields).toContain('COMPLETE');
  });

  it('keeps INDETERMINATE distinct from PASS/FAIL and states missing evidence', () => {
    const unknownAnalysis = makeAnalysis({
      evidence: {
        assertion_count: makeRecord({
          value: undefined,
          availability: Availability.UNKNOWN,
          reason: 'collector could not decide assertion count',
        }),
      },
    });
    const { report: unknownReport } = buildReport(unknownAnalysis);
    const html = render(unknownReport);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('INDETERMINATE');
    expect(fields).toContain('EVIDENCE_UNAVAILABLE');
    expect(fields).toContain('not available');
    expect(fields).toContain('collector could not decide assertion count');
    expect(fields).not.toContain('>PASS<');
    expect(fields).not.toContain('>FAIL<');
  });

  it('renders absent required evidence as missing, never as a zero or negative result', () => {
    const missingAnalysis = makeAnalysis({ evidence: {} });
    const { report: missingReport } = buildReport(missingAnalysis);
    const html = render(missingReport);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('REQUIRED_EVIDENCE_MISSING');
    expect(fields).toContain('missing');
    expect(fields).toContain('not available');
    expect(fields).not.toMatch(/assertion_count\s*[:=]\s*0/);
  });

  it('shows N/A as not applicable, never as a pass', () => {
    const e2eRule: RuleMetadata = { ...RULE, applies_to: [TestType.E2E] };
    const { report: e2eReport } = buildReport(makeAnalysis(), e2eRule);
    const html = render(e2eReport, [e2eRule]);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('N/A');
    expect(fields).toContain('RULE_NOT_APPLICABLE');
    expect(fields).toContain('does not apply');
    expect(fields).not.toContain('>PASS<');
  });

  it('keeps evaluation limitations distinct from static rule limitations', () => {
    const unknownAnalysis = makeAnalysis({
      evidence: {
        assertion_count: makeRecord({
          value: undefined,
          availability: Availability.UNKNOWN,
          reason: 'collector could not decide assertion count',
        }),
      },
    });
    const { report: unknownReport } = buildReport(unknownAnalysis);
    const html = render(unknownReport);
    const fields = findingFieldsBlock(html);
    const explanationAt = fields.indexOf('Rule-specific explanation');
    const limitationsAt = fields.indexOf('Relevant limitations');
    expect(explanationAt).toBeGreaterThanOrEqual(0);
    expect(limitationsAt).toBeGreaterThan(explanationAt);
    const relevant = fields.slice(limitationsAt);
    expect(relevant).toContain('unavailable');
    expect(relevant).toContain('collector could not decide assertion count');
  });

  it('shows provenance dimensions and says when absent', () => {
    const html = render(report);
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('rev-abc123');
    expect(fields).toContain('run:');
    expect(fields).toContain('not recorded');
  });
});

describe('HTML report — untrusted content escaping and safety (§3, §7)', () => {
  it('escapes HTML special characters', () => {
    expect(escapeHtml(`<a href="x">&\'</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  });

  it('keeps injection attempts inert in names, paths, reasons and rule text', () => {
    const payloadName = `PAYLOAD <script>alert("xss")</script> INJ_MARKER "quoted"`;
    const payloadFile = `src/PAYLOAD<img src=x onerror=alert(1)>.test.ts`;
    const scope = makeScope(
      4,
      payloadName,
      makeRecord({
        location: { file: payloadFile, line: 4 },
        reason: `"> <svg onload=alert(1)> javascript:alert(1)`,
        availability: Availability.UNKNOWN,
        value: undefined,
      }),
    );
    const analysis = makeAnalysis({ file: payloadFile, evidence: scope.evidence, tests: [scope] });
    const hostileRule: RuleMetadata = {
      ...RULE,
      description: `</p><script>alert('rule')</script>`,
      rationale: `<iframe src="javascript:alert(1)"></iframe>`,
    };
    const { report } = buildReport(analysis, hostileRule);
    const html = render(report, [hostileRule]);

    // No raw injected markup anywhere.
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<svg onload');
    expect(html).not.toContain('<iframe');
    // No raw injected tags anywhere (escaped text / quoted attribute values are inert).
    expect(html).not.toMatch(/<img\b/i);
    expect(html).not.toMatch(/<svg\b/i);
    // Escaped forms are visible as inert text.
    expect(html).toContain('&lt;script&gt;alert');
    expect(html).toContain('&lt;img src=x');
    // No javascript:/data: link targets.
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('href="data:');

    // Report data never reaches the static script block.
    const scriptBlocks = html.match(/<script>[\s\S]*?<\/script>/g) ?? [];
    for (const block of scriptBlocks) {
      expect(block).not.toContain('INJ_MARKER');
      expect(block).not.toContain('PAYLOAD');
      expect(block).not.toContain('CT-TEST-000');
    }
  });

  it('rejects traversal, absolute host paths and links to generated/external paths', () => {
    const traversal = makeAnalysis({
      evidence: {
        assertion_count: makeRecord({ location: { file: '../../etc/passwd', line: 1 } }),
      },
    });
    const traversalReport = buildReport(traversal).report;
    traversalReport.ruleResults[0].location = { file: '../../etc/passwd', line: 1 };
    const traversalHtml = render(traversalReport);
    expect(traversalHtml).not.toContain('../../etc/passwd');
    expect(traversalHtml).not.toContain('href="../');
    expect(traversalHtml).toContain('location unavailable');

    const absolute = buildReport(makeAnalysis()).report;
    absolute.ruleResults[0].location = { file: '/Users/secret/repo/src/a.ts', line: 3 };
    const absoluteHtml = render(absolute);
    expect(absoluteHtml).not.toContain('/Users/secret');
    expect(absoluteHtml).toContain('location unavailable');

    const windows = buildReport(makeAnalysis()).report;
    windows.ruleResults[0].location = { file: 'C:\\Users\\secret\\a.ts', line: 3 };
    const windowsHtml = render(windows);
    expect(windowsHtml).not.toContain('C:\\Users');
    expect(windowsHtml).not.toContain('C:/Users');

    const generated = buildReport(makeAnalysis()).report;
    generated.ruleResults[0].location = { file: 'node_modules/pkg/index.js', line: 3 };
    const generatedHtml = render(generated);
    expect(generatedHtml).toContain('node_modules/pkg/index.js');
    expect(generatedHtml).not.toContain('href="node_modules/pkg/index.js');
    expect(generatedHtml).toContain('not linked');
  });

  it('rejects URI-scheme and protocol-relative paths as non-repo-relative (defense in depth)', () => {
    const schemePaths = [
      'javascript:alert(1)',
      'data:text/html;base64,PHNjcmlwdD4=',
      'http://evil.com/x',
      'file:///etc/passwd',
      '//evil.com/x',
    ];
    for (const candidate of schemePaths) {
      expect({ candidate, result: repoRelativePath(candidate) }).toEqual({ candidate, result: undefined });
    }
    for (const candidate of schemePaths) {
      const report = buildReport(makeAnalysis()).report;
      report.ruleResults[0].location = { file: candidate, line: 1 };
      const html = render(report);
      expect(html).toContain('location unavailable');
      expect(html).not.toContain('href="javascript:');
      expect(html).not.toContain('href="data:');
      expect(html).not.toContain('href="http://evil.com');
      expect(html).not.toContain('href="file:///');
      expect(html).not.toContain('href="//evil.com');
    }
    // Legitimate repo-relative paths with colons after a slash stay usable.
    const legit = buildReport(makeAnalysis()).report;
    legit.ruleResults[0].location = { file: 'src/weird:name.test.ts', line: 2 };
    expect(render(legit)).toContain('href="src/weird%3Aname.test.ts#L2"');
  });

  it('renders repo-relative source links with reliable line numbers and markers', () => {
    const reliable = buildReport(makeAnalysis()).report;
    reliable.ruleResults[0].location = { file: 'src/orders/price.ts', line: 42 };
    const reliableHtml = render(reliable);
    expect(reliableHtml).toContain('href="src/orders/price.ts#L42"');
    expect(reliableHtml).toContain('src/orders/price.ts');
    expect(reliableHtml).toContain('line 42');
    // G1: the repo root is embedded only in the static script constant, never in visible markup.
    expect(scriptBlock(reliableHtml).outside).not.toContain(process.cwd());

    const approximate = buildReport(makeAnalysis()).report;
    approximate.ruleResults[0].location = { file: 'src/orders/price.ts', line: 42, approximate: true };
    const approximateHtml = render(approximate);
    expect(approximateHtml).toContain('~line 42 (approximate)');
    expect(approximateHtml).not.toContain('src/orders/price.ts#L42');

    const unavailable = buildReport(makeAnalysis()).report;
    delete unavailable.ruleResults[0].location;
    const unavailableHtml = render(unavailable);
    const fields = findingFieldsBlock(unavailableHtml);
    expect(fields).toContain('location unavailable');
  });
});

describe('HTML report — filtering controls and data (§4)', () => {
  function twoOutcomeReport(): { report: Record<string, any>; rules: RuleMetadata[] } {
    const passScope = makeScope(4, 'adds numbers', makeRecord({ value: 1 }));
    const failScope = makeScope(10, 'checks totals', makeRecord({ value: 0 }));
    const analysis = makeAnalysis({
      tests: [passScope, failScope],
      evidence: { assertion_count: makeRecord({ value: 1 }) },
    });
    return buildReport(analysis);
  }

  it('renders all four filter axes, labels, clear-all and an aria-live status', () => {
    const { report } = twoOutcomeReport();
    const html = render(report);
    const findings = section(html, 'section-findings');
    expect(findings).toContain('id="filter-file"');
    expect(findings).toContain('id="filter-test"');
    expect(findings).toContain('id="filter-rule"');
    expect(findings).toContain('id="filter-outcome"');
    expect(findings).toContain('for="filter-file"');
    expect(findings).toContain('for="filter-test"');
    expect(findings).toContain('for="filter-rule"');
    expect(findings).toContain('for="filter-outcome"');
    expect(findings).toContain('id="filter-clear"');
    expect(findings).toContain('Clear all');
    expect(findings).toMatch(/aria-live="polite"/);
    expect(findings).toContain('No findings match the current filters.');
  });

  it('carries filterable data attributes on every finding row', () => {
    const { report } = twoOutcomeReport();
    const html = render(report);
    const findings = section(html, 'section-findings');
    const articles = findings.match(/<article class="finding"[^>]*>/g) ?? [];
    expect(articles).toHaveLength(2);
    for (const article of articles) {
      expect(article).toContain('data-file=');
      expect(article).toContain('data-test=');
      expect(article).toContain('data-rule="CT-TEST-000"');
      expect(article).toMatch(/data-outcome="(PASS|FAIL|INDETERMINATE|N\/A)"/);
    }
    expect(articles.some((a) => a.includes('data-outcome="PASS"'))).toBe(true);
    expect(articles.some((a) => a.includes('data-outcome="FAIL"'))).toBe(true);
    expect(articles.some((a) => a.includes('data-test="adds numbers"'))).toBe(true);
    expect(articles.some((a) => a.includes('data-test="checks totals"'))).toBe(true);
  });

  it('outcome filter options contain only CheckTest outcomes, never policy dispositions', () => {
    const { report } = twoOutcomeReport();
    const html = render(report);
    const selectMatch = /<select id="filter-outcome"[\s\S]*?<\/select>/.exec(html);
    expect(selectMatch).not.toBeNull();
    const select = (selectMatch as RegExpExecArray)[0];
    const options = [...select.matchAll(/<option value="([^"]*)"/g)].map((m) => m[1]).filter((v) => v !== '');
    expect(options).toEqual(['PASS', 'FAIL', 'INDETERMINATE', 'N/A']);
    for (const disposition of ['BLOCK', 'BLOCKED', 'WARN', 'WARNED', 'CLEAR', 'IGNORE']) {
      expect(select).not.toContain(`value="${disposition}"`);
    }
  });

  it('shows an explicit empty state when the report has no findings', () => {
    const empty = {
      test: { id: 'empty', name: 'empty', file: 'src/empty.test.ts' },
      analysisStatus: 'SUCCESS',
      evaluationStatus: 'FAILED',
      completeness: 'COMPLETE',
      scope: 'test-body',
      test_type: { value: 'UNIT', source: 'EXPLICIT' },
      capabilities: {},
      evidence: {},
      ruleResults: [],
      schemaVersion: '0.6',
      testResults: [],
      summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
    };
    const html = toHtml({ report: empty });
    expect(section(html, 'section-findings')).toContain('No findings recorded in this report.');
  });
});

describe('HTML report — report location independence (G1, §3)', () => {
  function simpleHtml(): string {
    const analysis = makeAnalysis({ evidence: { assertion_count: makeRecord({ value: 1 }) } });
    return render(buildReport(analysis).report);
  }

  it('embeds the generation-time repo root only as a script constant', () => {
    const html = simpleHtml();
    const { script, outside } = scriptBlock(html);
    const root = process.cwd().replace(/\\/g, '/').replace(/\/+$/, '');
    const literal = JSON.stringify(root).replace(/</g, '\\u003c');
    expect(script).toContain(`var REPO_ROOT = ${literal};`);
    expect(outside).not.toContain(root);
  });

  it('compares the report location against the embedded root and degrades links to a visible text marker', () => {
    const { script } = scriptBlock(simpleHtml());
    expect(script).toContain('location.pathname');
    expect(script).toContain('decodeURIComponent');
    expect(script).toContain('path unavailable from this report location');
    expect(script).toContain('a[href]:not([href^="#"])');
    expect(script).toContain('reliability-marker');
    expect(script).not.toContain('innerHTML');
    expect(script).not.toMatch(/\.href\s*=/);
  });

  it('treats unusable roots and malformed locations as unavailable without throwing', () => {
    const spy = jest.spyOn(process, 'cwd').mockReturnValue('/');
    try {
      const html = render(buildReport(makeAnalysis()).report);
      const { script } = scriptBlock(html);
      expect(script).toContain('var REPO_ROOT = "";');
      expect(script).toContain("REPO_ROOT !== ''");
      expect(script).toContain('try {');
      expect(script).toContain('} catch (e) {');
    } finally {
      spy.mockRestore();
    }
  });

  it('escapes a root containing script-closing markup so it cannot break out of the script', () => {
    const spy = jest.spyOn(process, 'cwd').mockReturnValue('/tmp/evil</script><script>alert(1)</script>');
    try {
      const html = render(buildReport(makeAnalysis()).report);
      expect(html.match(/<\/script>/g) ?? []).toHaveLength(1);
      expect(html.match(/<script>/g) ?? []).toHaveLength(1);
      expect(html).toContain('\\u003c/script>');
      expect(html).not.toContain('<script>alert(1)');
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps the filtering contract intact alongside the location check', () => {
    const html = simpleHtml();
    const { script } = scriptBlock(html);
    expect(script).toContain("document.querySelectorAll('.finding')");
    expect(script).toContain("addEventListener('change'");
    expect(script).toContain('filter-status');
    expect(html).toContain('href="#section-findings"');
  });
});

describe('HTML report — URL-fragment filter state (G2, §4)', () => {
  function simpleHtml(): string {
    const analysis = makeAnalysis({ evidence: { assertion_count: makeRecord({ value: 1 }) } });
    return render(buildReport(analysis).report);
  }

  it('parses the fragment on load and syncs filter changes to the fragment', () => {
    const { script, outside } = scriptBlock(simpleHtml());
    expect(script).toContain("'#filters?'");
    expect(script).toContain('window.location.hash');
    expect(script).toContain('encodeURIComponent');
    expect(script).toContain('decodeURIComponent');
    expect(script).toMatch(/try\s*\{[\s\S]*decodeURIComponent[\s\S]*\}\s*catch/);
    expect(outside).not.toContain('#filters?');
  });

  it('accepts only known axes with existing option values — unknown or invalid input means no filter', () => {
    const { script } = scriptBlock(simpleHtml());
    expect(script).toMatch(/axes\.indexOf\(key\)/);
    expect(script).toContain('select.options');
    expect(script).toMatch(/select\.value = value/);
    expect(script).not.toContain('innerHTML');
    expect(script).not.toContain('outerHTML');
    expect(script).not.toContain('insertAdjacentHTML');
    expect(script).not.toContain('document.write');
  });

  it('resets the fragment on clear-all and keeps aria-live status and empty-state updates', () => {
    const { script } = scriptBlock(simpleHtml());
    expect(script).toMatch(
      /clear\.addEventListener\('click', function \(\) \{[\s\S]*?apply\(\);[\s\S]*?syncFragment\(\);[\s\S]*?\}\);/,
    );
    expect(script).toMatch(
      /addEventListener\('change', function \(\) \{[\s\S]*?apply\(\);[\s\S]*?syncFragment\(\);[\s\S]*?\}\);/,
    );
    expect(script).toContain('status.textContent');
    expect(script).toContain('emptyFilters.textContent');
    expect(script).toContain('readFragment();');
  });
});

describe('HTML report — baseline changes (§5)', () => {
  const { report } = buildReport(makeAnalysis());

  it('states no baseline supplied when none is available (not CLEAR, not all persistent)', () => {
    const html = render(report);
    const baseline = section(html, 'section-baseline');
    expect(baseline).toContain('No baseline supplied — no comparison performed.');
    expect(baseline).not.toMatch(/\bCLEAR\b/);
    expect(baseline).not.toContain('persistent');
  });

  it('renders all nine categories faithfully and never collapses changed/newly-indeterminate into resolved', () => {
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
        {
          category: 'newly_indeterminate',
          ruleId: 'CT-TEST-000',
          outcomeAfter: 'INDETERMINATE',
          reasonCode: 'EVIDENCE_UNAVAILABLE',
          reason: 'missing evidence',
        },
        {
          category: 'resolved',
          ruleId: 'CT-TEST-001',
          outcomeBefore: 'FAIL',
          reasonCode: 'RESOLVED',
          reason: 'absent on comparable rerun',
        },
      ],
    } as unknown as ComparisonResult;
    const html = render(report, [RULE], {
      baseline: { baselineRevision: 'rev-base', currentRevision: 'rev-cur', result: comparison },
    });
    const baseline = section(html, 'section-baseline');
    expect(baseline).toContain('rev-base');
    expect(baseline).toContain('rev-cur');
    expectOrder(baseline, [
      'new',
      'resolved',
      'persistent',
      'changed',
      'newly indeterminate',
      'newly applicable',
      'no longer applicable',
      'unmatched/ambiguous',
      'not comparable',
    ]);
    expect(baseline).toContain('FAIL → INDETERMINATE');
    expect(baseline).toContain('evidence became unavailable');
    expect(baseline).toContain('missing evidence');
    expect(baseline).toContain('absent on comparable rerun');
  });

  it('shows not comparable explicitly with no fabricated category counts', () => {
    const comparison = {
      status: 'NOT_COMPARABLE',
      comparability: {
        status: 'NOT_COMPARABLE',
        inputs: [
          {
            input: 'config',
            state: 'incompatible',
            code: 'CONFIG_FINGERPRINT_MISMATCH',
            reason: 'config fingerprint differs',
            details: [],
          },
        ],
        context: {},
        blockingReasons: ['config fingerprint differs'],
        partialReasons: [],
      },
      counts: {
        new: 0,
        resolved: 0,
        persistent: 0,
        changed: 0,
        newly_indeterminate: 0,
        newly_applicable: 0,
        no_longer_applicable: 0,
        unmatched_ambiguous: 0,
        not_comparable: 0,
      },
      entries: [],
    } as unknown as ComparisonResult;
    const html = render(report, [RULE], { baseline: { result: comparison } });
    const baseline = section(html, 'section-baseline');
    expect(baseline.toLowerCase()).toContain('not comparable');
    expect(baseline).toContain('config fingerprint differs');
    expect(baseline).not.toContain('class="baseline-counts"');
  });
});

describe('HTML report — policy disposition distinct from outcome (§6)', () => {
  const { report } = buildReport(makeAnalysis());

  it('states policy disposition not available when policy was not evaluated', () => {
    const html = render(report);
    const policy = section(html, 'section-policy');
    expect(policy).toContain('Policy disposition not available');
    expect(policy).not.toMatch(/\bCLEAR\b/);
    expect(policy).not.toContain('PASS');
  });

  it('renders the recorded disposition, conditions and the non-conflation note', () => {
    const policy: PolicyEvaluation = {
      disposition: 'WARNED',
      exitCode: 0,
      incompleteAnalysis: true,
      conditions: [
        {
          condition: 'indeterminate',
          action: 'warn',
          configuredAction: 'warn',
          count: 1,
          rules: ['CT-TEST-000'],
          appliedExceptions: [],
        },
      ],
    };
    const html = render(report, [RULE], { policy });
    const policySection = section(html, 'section-policy');
    expect(policySection).toContain('WARNED');
    expect(policySection).toContain('Policy disposition — NOT a test outcome');
    expect(policySection).toContain('indeterminate');
    expect(policySection).toContain('WARN');
    expect(policySection).toContain('CT-TEST-000');
    expect(policySection).toContain('does not mean a test failed');
    expect(policySection).toContain('does not mean rule verdicts passed');
    expect(policySection).toContain('underlying outcomes unchanged');
    // Outcomes in the findings section stay as recorded (PASS from THRESHOLD_SATISFIED).
    const fields = findingFieldsBlock(html);
    expect(fields).toContain('PASS');
  });
});

describe('HTML report — malformed input, determinism and large reports (§8)', () => {
  it('fails safely on malformed or unknown report shapes', () => {
    for (const bad of ['{not json', '[]', 'null', '{"ruleResults":"oops"}']) {
      const html = toHtml({ report: bad });
      expect(html.startsWith('<!doctype html>')).toBe(true);
      expect(html).toContain('could not be rendered');
      expect(html).toContain('malformed');
      expect(html).not.toContain('id="section-findings"');
    }
  });

  it('renders finding details collapsed (partial detail) and repeats deterministically', () => {
    const scopes = Array.from({ length: 10 }, (_, i) =>
      makeScope(
        i + 2,
        `case ${i + 1}`,
        makeRecord({ value: 1, location: { file: 'src/sample.test.ts', line: i + 2 } }),
      ),
    );
    const analysis = makeAnalysis({ tests: scopes, evidence: { assertion_count: makeRecord({ value: 1 }) } });
    const { report } = buildReport(analysis);
    const first = render(report);
    const second = render(report);
    expect(first).toBe(second);
    const details = first.match(/<details class="finding-detail"/g) ?? [];
    expect(details).toHaveLength(10);
    expect(first).not.toMatch(/<details class="finding-detail"[^>]*\bopen\b/);
    expect(first.match(/<summary>/g) ?? []).toHaveLength(10);
  });
});

describe('HTML report — subject and evidence-not-available branch coverage', () => {
  it('covers subject location fallbacks and optional test/identity details', () => {
    const scope = makeScope(4, 'adds numbers', makeRecord({ value: 1 }));
    const seeded = { tests: [scope], evidence: { assertion_count: makeRecord({ value: 1 }) } };
    const { report } = buildReport(makeAnalysis(seeded));
    const finding = report.ruleResults[0];
    delete finding.location;
    const testId = report.testResults[0].test.id;
    report.testResults[0].test = { id: testId, line: 4 };
    finding.finding_identity = {
      subject: { framework: 'jest', kind: 'it', suite: ['a', 'b'], name: 'nm', test_case: 'tcase' },
    };
    const html = render(report, []);
    expect(html).toContain('declaration line: 4');
    expect(html).toContain('suite: a &gt; b');
    expect(html).toContain('subject name: nm');
    expect(html).toContain('subject test_case: tcase');
    expect(html).toContain('framework: jest');
    expect(html).toContain('kind: it');

    const scope2 = makeScope(4, 'adds numbers', makeRecord({ value: 1 }));
    const { report: r2 } = buildReport(
      makeAnalysis({ tests: [scope2], evidence: { assertion_count: makeRecord({ value: 1 }) } }),
    );
    delete r2.ruleResults[0].location;
    r2.ruleResults[0].finding_identity = { subject: { suite: 'not-an-array' } };
    r2.testResults[0].test = {
      id: r2.testResults[0].test.id,
      name: 'n',
      test_case: 'tc',
      framework: 'jest',
      declaration: 'it',
      line: 4,
    };
    const html2 = render(r2, []);
    expect(html2).toContain('test_case: tc');
    expect(html2).not.toContain('suite:');

    const noTestReport = (file: string): Record<string, any> => {
      const { report: r } = buildReport(makeAnalysis());
      delete r.ruleResults[0].test_id;
      delete r.ruleResults[0].location;
      r.ruleResults[0].finding_identity = {};
      r.test = { file };
      return r;
    };
    const linkable = render(noTestReport('src/thing.test.ts'), []);
    expect(linkable).toContain(
      '<div class="subject-location"><a href="src/thing.test.ts">src/thing.test.ts</a> <span class="reliability-marker">location unavailable (no recorded line)</span></div></dd>',
    );

    const nonLinkable = render(noTestReport('node_modules/pkg/x.test.ts'), []);
    expect(nonLinkable).toContain('location unavailable (no recorded line)');
    expect(nonLinkable).not.toContain('href="node_modules');

    const unlocatable = render(noTestReport('/outside/secret.test.ts'), []);
    expect(unlocatable).toContain('location unavailable');
    expect(unlocatable).not.toContain('/outside/secret');
  });

  it('covers evidence-not-available availability, limitation and empty branches', () => {
    const scope = makeScope(4, 'adds numbers', makeRecord({ value: 1 }));
    scope.evidence.na_with_reason = makeRecord({
      availability: Availability.NOT_APPLICABLE,
      value: undefined,
      reason: 'not needed',
    });
    scope.evidence.na_no_reason = makeRecord({ availability: Availability.NOT_APPLICABLE, value: undefined });
    scope.evidence.unknown_no_reason = makeRecord({ availability: Availability.UNKNOWN, value: undefined });
    scope.evidence.known_ev = makeRecord({ value: 2 });
    const { report } = buildReport(
      makeAnalysis({ tests: [scope], evidence: { assertion_count: makeRecord({ value: 1 }) } }),
    );
    const finding = report.ruleResults[0];
    finding.evidence = ['missing_ev', 123, 'na_with_reason', 'na_no_reason', 'unknown_no_reason', 'known_ev'];
    finding.evaluation = {
      ...finding.evaluation,
      limitations: [
        { kind: 'missing', reason_code: 'M', detail: 'miss', evidence_ref: 'ref-1' },
        { kind: 'unavailable' },
        { kind: 'unsupported' },
        { kind: 'stale' },
        { kind: 'other' },
        { kind: 123 },
      ],
    };
    const html = render(report, []);
    expect(html).toContain('<strong>missing</strong> required evidence: missing_ev');
    expect(html).toContain(
      '<strong>not applicable</strong>: na_with_reason — availability NOT_APPLICABLE — not needed.',
    );
    expect(html).toContain('<strong>not applicable</strong>: na_no_reason — availability NOT_APPLICABLE.');
    expect(html).toContain(
      '<strong>not available</strong>: unknown_no_reason — availability UNKNOWN (not a zero; never a negative result).',
    );
    expect(html).not.toContain('<strong>not available</strong>: known_ev');
    expect(html).toContain('<strong>missing</strong> (M) — miss [evidence_ref: ref-1]');
    expect(html).toContain('<li><strong>unavailable</strong></li>');
    expect(html).toContain('<li><strong>unsupported</strong></li>');
    expect(html).toContain('<li><strong>stale</strong></li>');
    const notAvailable = html.slice(
      html.indexOf('<dt>Evidence not available</dt>'),
      html.indexOf('<dt>Reason code</dt>'),
    );
    expect(notAvailable).not.toContain('<strong>other</strong>');
    expect(notAvailable).not.toContain('<strong>123</strong>');

    const { report: emptyReport } = buildReport(makeAnalysis());
    const emptyFinding = emptyReport.ruleResults[0];
    delete emptyFinding.test_id;
    emptyFinding.evidence = [];
    emptyFinding.evaluation = { ...emptyFinding.evaluation, limitations: [] };
    const emptyHtml = render(emptyReport, []);
    expect(emptyHtml).toContain('No missing or unavailable evidence recorded.');
  });
});
