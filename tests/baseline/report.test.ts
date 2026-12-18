/**
 * Comparison reporter tests (docs/baseline-contract.md §4–§6; roadmap §3.6,
 * §3.8; P3.5). Pure formatting tests over P3.3 `compareBaselines` results: the
 * JSON and human renderings must agree on counts and entries, be deterministic,
 * reproduce the §3.6 example shape and never present a newly indeterminate
 * finding as resolved.
 */

import {
  baselineFromReport,
  compareBaselines,
  COMPARISON_CATEGORIES,
  COMPARISON_CATEGORY_LABELS,
  COMPARISON_COUNT_LABELS,
  buildComparisonReportPayload,
  renderComparisonReport,
  serializeComparisonReportJson,
  type Baseline,
  type BaselineRule,
} from '../../src/baseline';
import {
  CART_EVIDENCE_ID,
  CART_FILE,
  CART_FINDING_ID,
  DEFAULT_RULES,
  FIXED_TIMESTAMP,
  clone,
  minimalReport,
  reportFinding,
} from './helpers';

const BASELINE_PATH = '.checktest/baseline.json';
const SECOND_FINDING_ID = 'v1|CT-INT-001|tests%2Funit%2Fcart.test.ts|jest|it||adds%20second|';
const THIRD_FINDING_ID = 'v1|CT-INT-001|tests%2Funit%2Fother.test.ts|jest|it||adds%20third|';
const SECOND_FILE = 'tests/unit/other.test.ts';

interface BuildOptions {
  /** `null` omits repository.id (unknown repository identity). Default `example/repo`. */
  repositoryId?: string | null;
  checktestVersion?: string;
  timestamp?: string;
  selectedRules?: readonly BaselineRule[];
}

function build(report: Record<string, unknown>, options: BuildOptions = {}): Baseline {
  const repositoryId = options.repositoryId === undefined ? 'example/repo' : options.repositoryId;
  return baselineFromReport(report, {
    checktestVersion: options.checktestVersion ?? '2.8.0',
    timestamp: options.timestamp ?? FIXED_TIMESTAMP,
    selectedRules: options.selectedRules ?? DEFAULT_RULES,
    adapterVersion: '0.1.0',
    ...(repositoryId === null ? {} : { repositoryId }),
  });
}

function reportWithFindings(findings: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return { ...minimalReport(), ...overrides, ruleResults: findings };
}

/** A file-scoped finding (no per-declaration subject) — the resolvable scope shape. */
function fileScopedFinding(findingId: string, evidenceRefs: string[] = [CART_EVIDENCE_ID]) {
  const finding = reportFinding({ findingId, evidenceRefs });
  const identity = finding.finding_identity as { subject: Record<string, unknown> };
  delete identity.subject.framework;
  delete identity.subject.kind;
  delete identity.subject.name;
  return finding;
}

function reportInput(baseline: Baseline, current: Baseline) {
  return {
    baselinePath: BASELINE_PATH,
    baseline,
    current,
    result: compareBaselines(baseline, current),
  };
}

function humanCountLine(human: string, label: string): string | undefined {
  return human.split('\n').find((line) => line.startsWith(`${label}:`) && /:\s+\d+$/.test(line));
}

function humanCount(human: string, label: string): number {
  const line = humanCountLine(human, label);
  if (line === undefined) throw new Error(`missing human count line for '${label}'`);
  return Number(line.slice(line.lastIndexOf(':') + 1).trim());
}

function expectHumanAgreesWithJson(input: ReturnType<typeof reportInput>): string {
  const human = renderComparisonReport(input);
  const payload = buildComparisonReportPayload(input);

  // Header context.
  expect(human).toContain('checktest baseline compare');
  expect(human).toContain(`Baseline: ${BASELINE_PATH}`);
  expect(human).toContain(`Comparison: ${payload.status}`);

  // All nine count lines appear in fixed order and equal the JSON counts.
  const countLabels = COMPARISON_CATEGORIES.map((category) => COMPARISON_COUNT_LABELS[category]);
  const printedLabels = human
    .split('\n')
    .filter((line) => /^[A-Za-z/ ]+:\s+\d+$/.test(line))
    .map((line) => line.slice(0, line.indexOf(':')).trim());
  expect(printedLabels).toEqual(countLabels);
  for (const category of COMPARISON_CATEGORIES) {
    expect(humanCount(human, COMPARISON_COUNT_LABELS[category])).toBe(payload.counts[category]);
  }

  // Every JSON entry is listed with its subject and reason; count lines and entries agree.
  for (const entry of payload.entries) {
    const subject = [entry.ruleId, entry.file].filter((part): part is string => part !== undefined).join(' ');
    expect(human).toContain(`  ${subject || entry.reasonCode}\n`);
    expect(human).toContain(`  Reason: ${entry.reason}\n`);
    if (
      entry.outcomeBefore !== undefined &&
      entry.outcomeAfter !== undefined &&
      entry.outcomeBefore !== entry.outcomeAfter
    ) {
      expect(human).toContain(`  ${entry.outcomeBefore} -> ${entry.outcomeAfter}\n`);
    }
    expect(human).toContain(`${COMPARISON_CATEGORY_LABELS[entry.category]}:\n`);
  }
  const reasonLines = human.match(/^\s*Reason: /gm) ?? [];
  expect(reasonLines).toHaveLength(payload.entries.length);

  // JSON counts are internally consistent with JSON entries.
  for (const category of COMPARISON_CATEGORIES) {
    const entries = payload.entries.filter((entry) => entry.category === category).length;
    expect(payload.counts[category]).toBe(entries);
  }
  return human;
}

describe('comparison report — JSON payload', () => {
  it('carries the baseline envelope, counts, entries with identity/evidence refs, and comparability', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());
    const input = reportInput(baseline, current);
    const payload = buildComparisonReportPayload(input);

    expect(payload).toMatchObject({
      kind: 'baseline',
      schemaVersion: '0.6',
      operation: 'compare',
      status: 'COMPARABLE',
      baselinePath: BASELINE_PATH,
      baseline: {
        baselineFormatVersion: 1,
        checktestVersion: '2.8.0',
        reportSchemaVersion: '0.6',
        timestamp: FIXED_TIMESTAMP,
        completeness: 'COMPLETE',
        findingCount: 1,
      },
      current: {
        checktestVersion: '2.8.0',
        reportSchemaVersion: '0.6',
        completeness: 'COMPLETE',
        findingCount: 1,
      },
      counts: { persistent: 1, new: 0, resolved: 0, changed: 0, not_comparable: 0 },
    });
    expect(payload.entries).toHaveLength(1);
    expect(payload.entries[0]).toMatchObject({
      category: 'persistent',
      findingId: CART_FINDING_ID,
      file: CART_FILE,
      evidenceBefore: [CART_EVIDENCE_ID],
      evidenceAfter: [CART_EVIDENCE_ID],
    });
    expect(payload.comparability.inputs).toHaveLength(8);
  });

  it('is deterministic for identical inputs and ends with a single newline', () => {
    const baseline = build(minimalReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const input = reportInput(baseline, current);

    const first = serializeComparisonReportJson(input);
    const second = serializeComparisonReportJson(input);
    expect(first).toBe(second);
    expect(first.endsWith('\n')).toBe(true);
    expect(first.endsWith('\n\n')).toBe(false);
    expect(JSON.parse(first)).toEqual(buildComparisonReportPayload(input));
  });

  it('does not mutate either baseline or the comparison result', () => {
    const baseline = build(minimalReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const input = reportInput(baseline, current);
    const baselineBefore = JSON.stringify(baseline);
    const currentBefore = JSON.stringify(current);
    const resultBefore = JSON.stringify(input.result);

    serializeComparisonReportJson(input);
    renderComparisonReport(input);

    expect(JSON.stringify(baseline)).toBe(baselineBefore);
    expect(JSON.stringify(current)).toBe(currentBefore);
    expect(JSON.stringify(input.result)).toBe(resultBefore);
  });
});

describe('comparison report — human output matches JSON', () => {
  it('summarizes new, resolved and changed findings and lists every entry by category', () => {
    const baseline = build(
      reportWithFindings([fileScopedFinding(CART_FINDING_ID), fileScopedFinding(SECOND_FINDING_ID)]),
    );
    baseline.scope.files = [CART_FILE, SECOND_FILE];
    const current = build(
      reportWithFindings([
        reportFinding({ findingId: CART_FINDING_ID, result: 'PASS' }),
        reportFinding({ findingId: THIRD_FINDING_ID, file: SECOND_FILE }),
      ]),
    );
    current.scope.files = [CART_FILE, SECOND_FILE];
    const input = reportInput(baseline, current);

    expect(input.result.status).toBe('COMPARABLE');
    expect(input.result.counts).toMatchObject({ new: 1, resolved: 1, changed: 1, persistent: 0 });

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('New:\n');
    expect(human).toContain('Resolved:\n');
    expect(human).toContain('Changed:\n');
    expect(human).toContain('  FAIL -> PASS\n');
    expect(human).toContain('Comparability: 8 inputs (8 compatible, 0 incompatible, 0 unknown)');
    expect(human).not.toContain('  repository_identity');
  });

  it('identical comparable runs: persistent finding and all-compatible comparability line', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport());
    const input = reportInput(baseline, current);
    expect(input.result.status).toBe('COMPARABLE');

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Persistent:\n');
    expect(human).toContain('  CT-INT-001 tests/unit/cart.test.ts\n');
    expect(human).toContain('  Reason: matched finding with materially equivalent outcome (FAIL)\n');
    expect(human).toContain('Comparability: 8 inputs (8 compatible, 0 incompatible, 0 unknown)');
  });

  it('is deterministic for identical inputs', () => {
    const baseline = build(minimalReport());
    const current = build(reportWithFindings([reportFinding({ result: 'PASS' })]));
    const input = reportInput(baseline, current);
    expect(renderComparisonReport(input)).toBe(renderComparisonReport(input));
  });

  it('surfaces comparison context lines (revision, CheckTest version) in human output', () => {
    const baseline = build(minimalReport(), { checktestVersion: '2.8.0' });
    baseline.repository.revision = 'abc123';
    const current = build(minimalReport(), { checktestVersion: '2.9.0' });
    current.repository.revision = 'def456';
    const input = reportInput(baseline, current);
    expect(input.result.status).toBe('COMPARABLE');

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Revision: baseline abc123 -> current def456');
    expect(human).toContain('CheckTest version: 2.8.0 -> 2.9.0');
  });

  it('renders full context and non-compatible input lines deterministically when scope/rules/config/adapters differ', () => {
    const baseline = clone(build(minimalReport(), { checktestVersion: '2.8.0' }));
    const current = clone(build(minimalReport(), { checktestVersion: '2.9.0' }));
    baseline.repository.revision = 'abc123';
    current.repository.revision = 'def456';
    baseline.scope.files = [CART_FILE, 'tests/unit/removed.test.ts'];
    current.scope.files = [CART_FILE, SECOND_FILE];
    baseline.config = {
      fingerprint: `sha256:${'0'.repeat(64)}`,
      summary: { rules: ['CT-INT-001'], type: 'UNIT', adapter: 'typescript-jest-adapter' },
    };
    current.config = {
      fingerprint: `sha256:${'1'.repeat(64)}`,
      summary: { rules: ['CT-INT-001', 'CT-EXTRA-001'], type: 'UNIT', adapter: 'typescript-jest-adapter' },
    };
    baseline.rules = [
      { id: 'CT-A', version: '1.0', status: 'active' },
      { id: 'CT-B', version: '1.0', status: 'active' },
      { id: 'CT-C', version: '1.0', status: 'active' },
    ];
    current.rules = [
      { id: 'CT-A', version: '1.1', status: 'active' },
      { id: 'CT-B', version: '1.0', status: 'deprecated' },
      { id: 'CT-D', version: '1.0', status: 'active' },
    ];
    baseline.adapters = [{ id: 'typescript-jest-adapter', version: '0.1.0', collectors: ['0.1.0'] }];
    current.adapters = [
      { id: 'typescript-jest-adapter', version: '0.2.0', collectors: ['0.1.0'] },
      { id: 'extra-adapter', version: '0.1.0', collectors: ['0.1.0'] },
    ];
    baseline.scope.capabilities = { assertion_forms: 'AVAILABLE' };
    current.scope.capabilities = { assertion_forms: 'PARTIAL' };
    current.findings[0].rule_version = '1.1';

    const input = reportInput(baseline, current);
    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Revision: baseline abc123 -> current def456');
    expect(human).toContain('CheckTest version: 2.8.0 -> 2.9.0');
    expect(human).toContain(`Scope added: ${SECOND_FILE}`);
    expect(human).toContain('Scope removed: tests/unit/removed.test.ts');
    expect(human).toContain('Configuration change: fingerprint differs');
    expect(human).toContain('config.summary.rules');
    expect(human).toContain('Rule version change: CT-A 1.0 -> 1.1');
    expect(human).toContain('Rule added: CT-D');
    expect(human).toContain('Rule removed: CT-C');
    expect(human).toContain('Rule status change: CT-B active -> deprecated');
    expect(human).toContain('Adapter change: typescript-jest-adapter version_changed');
    expect(human).toContain('Adapter change: extra-adapter added');
    expect(human).toContain('Capability change: assertion_forms AVAILABLE -> PARTIAL');
    expect(human).toContain('  rule_set [unknown] RULE_SET_CHANGED:');
    expect(human).toContain('    rule added: CT-D');
    expect(human).toContain('    capability assertion_forms downgraded: AVAILABLE -> PARTIAL');
    expect(human).toContain('    config.summary.rules: ["CT-INT-001"] -> ["CT-INT-001","CT-EXTRA-001"]');
    expect(human).toBe(renderComparisonReport(input));
  });
});

describe('comparison report — §3.6 example shape', () => {
  it('FAIL -> INDETERMINATE is shown as newly indeterminate with before -> after and reason, never resolved', () => {
    const baseline = build(minimalReport());
    const current = build(
      reportWithFindings([
        reportFinding({ result: 'INDETERMINATE', reasonCode: 'REQUIRED_EVIDENCE_MISSING', evidenceRefs: [] }),
      ]),
    );
    const input = reportInput(baseline, current);
    expect(input.result.counts.newly_indeterminate).toBe(1);
    expect(input.result.counts.resolved).toBe(0);

    const payload = buildComparisonReportPayload(input);
    expect(payload.status).toBe('COMPARABLE');
    expect(payload.counts).toMatchObject({ newly_indeterminate: 1, resolved: 0, changed: 0 });
    expect(payload.entries).toHaveLength(1);
    expect(payload.entries[0]).toMatchObject({
      category: 'newly_indeterminate',
      outcomeBefore: 'FAIL',
      outcomeAfter: 'INDETERMINATE',
      reasonCode: 'OUTCOME_BECAME_INDETERMINATE',
    });
    expect(payload.entries.some((entry) => entry.category === 'resolved')).toBe(false);

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Newly indeterminate:\n');
    expect(human).toContain('  CT-INT-001 tests/unit/cart.test.ts\n');
    expect(human).toContain('  FAIL -> INDETERMINATE\n');
    expect(human).toContain('  Reason: outcome FAIL -> INDETERMINATE (loss of evaluability, not a resolution)');
    expect(human).toContain('missing evidence: assertion_count');
    expect(humanCount(human, 'Resolved findings')).toBe(0);
    expect(human).not.toContain('\nResolved:\n');
    expect(human).not.toContain('Resolved findings:\n');
  });
});

describe('comparison report — explicit incomparability', () => {
  it('NOT_COMPARABLE is explicit in JSON and human output with blocking comparability input and no delta', () => {
    const baseline = build(minimalReport());
    const current = build(minimalReport(), { repositoryId: 'example/other' });
    const input = reportInput(baseline, current);
    expect(input.result.status).toBe('NOT_COMPARABLE');

    const payload = buildComparisonReportPayload(input);
    expect(payload.status).toBe('NOT_COMPARABLE');
    expect(payload.counts).toEqual({
      new: 0,
      resolved: 0,
      persistent: 0,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 1,
    });
    expect(payload.entries).toEqual([
      expect.objectContaining({ category: 'not_comparable', reasonCode: 'REPOSITORY_IDENTITY_MISMATCH' }),
    ]);

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Comparison: NOT_COMPARABLE');
    expect(human).toContain('Comparability: 8 inputs (7 compatible, 1 incompatible, 0 unknown)');
    expect(human).toContain(
      "  repository_identity [incompatible] REPOSITORY_IDENTITY_MISMATCH: repository.id differs: baseline 'example/repo' vs current 'example/other'",
    );
    expect(human).toContain('Not comparable:\n');
    expect(human).toContain('  REPOSITORY_IDENTITY_MISMATCH\n');
    expect(humanCount(human, 'Not comparable')).toBe(1);
    expect(humanCount(human, 'Resolved findings')).toBe(0);
  });

  it('PARTIAL unknown comparability is explicit in human output (unknown input listed)', () => {
    const baseline = build(minimalReport(), { repositoryId: null });
    const current = build(minimalReport(), { repositoryId: null });
    const input = reportInput(baseline, current);
    expect(input.result.status).toBe('PARTIAL');

    const human = expectHumanAgreesWithJson(input);
    expect(human).toContain('Comparison: PARTIAL');
    expect(human).toContain('Comparability: 8 inputs (7 compatible, 0 incompatible, 1 unknown)');
    expect(human).toContain('  repository_identity [unknown] REPOSITORY_IDENTITY_UNKNOWN:');
    expect(humanCount(human, 'Persistent findings')).toBe(1);
  });

  it('lists comparability input details for non-compatible inputs deterministically', () => {
    const baseline = build(minimalReport());
    const current = clone(build(minimalReport()));
    current.scope.files = [];
    const input = reportInput(baseline, current);

    const first = renderComparisonReport(input);
    const second = renderComparisonReport(input);
    expect(first).toBe(second);
    expect(first).toContain('  scope [unknown] SCOPE_REDUCED:');
    expect(first).toContain(`    removed: ${CART_FILE}`);
  });
});
