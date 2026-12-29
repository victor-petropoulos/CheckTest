/**
 * Concise Markdown summary reporter (P6.2; docs/report-viewer-spec.md §7;
 * roadmap §6.7).
 *
 * Same rules as the HTML reporter: presentation ONLY over the existing JSON
 * report envelope plus optional recorded policy/baseline results; deterministic;
 * untrusted values escaped; no leading score; completeness and limitations
 * before findings; policy disposition never conflated with outcomes.
 */

import type { ComparisonResult } from '../baseline/compare';
import type { PolicyConditionResult, PolicyEvaluation } from '../policy/types';
import { parseReportForView, repoRelativePath, type ReportViewInput } from './shared';

type Json = Record<string, any>;
type OutcomeCounts = Record<string, number>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Escape untrusted text for a Markdown line: one line, no raw HTML or link/image syntax. */
export function escapeMarkdown(value: unknown, fallback = 'not recorded'): string {
  let raw: string;
  if (value === undefined || value === null || value === '') raw = fallback;
  else raw = String(value);
  return raw
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[<>]/g, '\\$&')
    .replace(/[![\]]/g, '\\$&');
}

/** Escape untrusted text for a Markdown table cell: pipes must not split the cell. */
function escapeTableCell(value: unknown, fallback = 'not recorded'): string {
  return escapeMarkdown(value, fallback).replace(/\|/g, '\\|');
}

function text(value: unknown, fallback = 'not recorded'): string {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value);
}

function emptyOutcomeCounts(): OutcomeCounts {
  return { PASS: 0, FAIL: 0, INDETERMINATE: 0, 'N/A': 0 };
}

function findTestResult(report: Json, testId: unknown): Json | undefined {
  if (typeof testId !== 'string') return undefined;
  for (const raw of asArray(report.testResults)) {
    const entry = asRecord(raw);
    if (asRecord(entry.test).id === testId) return entry;
  }
  return undefined;
}

function subjectLine(finding: Json, report: Json): string {
  const test = findTestResult(report, finding.test_id);
  const testName = test !== undefined ? asRecord(test.test).name : undefined;
  const rawFile =
    (isRecord(finding.location) ? finding.location.file : undefined) ??
    asRecord(asRecord(finding.finding_identity).subject).file ??
    asRecord(report.test).file;
  const repo = repoRelativePath(rawFile);
  const filePart = repo !== undefined ? repo.path : 'location unavailable';
  const testPart = typeof testName === 'string' && testName !== '' ? testName : undefined;
  return testPart !== undefined ? `${filePart} — ${testPart}` : filePart;
}

function countOutcomes(findings: readonly Json[]): OutcomeCounts {
  const counts = emptyOutcomeCounts();
  for (const finding of findings) {
    const outcome = text(finding.result, '');
    if (outcome in counts) counts[outcome] += 1;
  }
  return counts;
}

function outcomeCountsSummary(counts: OutcomeCounts): string {
  return `PASS ${counts.PASS} · FAIL ${counts.FAIL} · INDETERMINATE ${counts.INDETERMINATE} · N/A ${counts['N/A']}`;
}

function groupByRule(findings: readonly Json[]): Map<string, OutcomeCounts> {
  const byRule = new Map<string, OutcomeCounts>();
  for (const finding of findings) {
    const ruleId = text(finding.rule_id);
    let bucket = byRule.get(ruleId);
    if (bucket === undefined) {
      bucket = emptyOutcomeCounts();
      byRule.set(ruleId, bucket);
    }
    const outcome = text(finding.result, '');
    if (outcome in bucket) bucket[outcome] += 1;
  }
  return byRule;
}

function renderRuleBreakdown(findings: readonly Json[], rulesById: Map<string, { name?: string }>): string[] {
  const lines: string[] = ['Findings by rule:'];
  const byRule = groupByRule(findings);
  for (const ruleId of [...byRule.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const bucket = byRule.get(ruleId) as OutcomeCounts;
    const name = rulesById.get(ruleId)?.name;
    lines.push(
      `- ${escapeMarkdown(ruleId)}${name !== undefined ? ` (${escapeMarkdown(name)})` : ''}: ${outcomeCountsSummary(bucket)}`,
    );
  }
  return lines;
}

function renderFindingLine(report: Json, finding: Json, index: number): string {
  const ruleId = text(finding.rule_id);
  const outcome = text(finding.result);
  const evaluation = asRecord(finding.evaluation);
  const reasonCode = text(evaluation.reason_code, 'not recorded');
  return (
    `${index + 1}. ${escapeMarkdown(ruleId)} — ${escapeMarkdown(outcome)} — ` +
    `${escapeMarkdown(subjectLine(finding, report))} — reason code \`${escapeMarkdown(reasonCode, 'not recorded')}\``
  );
}

function renderFindings(report: Json, findings: readonly Json[], rulesById: Map<string, { name?: string }>): string[] {
  const lines: string[] = ['## 4. Findings', ''];
  if (findings.length === 0) {
    lines.push('No findings recorded in this report.', '');
    return lines;
  }
  lines.push(`Outcome counts (plain counts, no score): ${outcomeCountsSummary(countOutcomes(findings))}`, '');
  lines.push(...renderRuleBreakdown(findings, rulesById));
  lines.push('', 'Findings:', '');
  findings.forEach((finding, index) => lines.push(renderFindingLine(report, finding, index)));
  lines.push('');
  return lines;
}

type BaselineRow = readonly [keyof ComparisonResult['counts'], string];

const BASELINE_ROWS: readonly BaselineRow[] = [
  ['new', 'new'],
  ['resolved', 'resolved'],
  ['persistent', 'persistent'],
  ['changed', 'changed'],
  ['newly_indeterminate', 'newly indeterminate'],
  ['newly_applicable', 'newly applicable'],
  ['no_longer_applicable', 'no longer applicable'],
  ['unmatched_ambiguous', 'unmatched/ambiguous'],
  ['not_comparable', 'not comparable'],
];

function renderBaselineNotComparable(result: ComparisonResult): string[] {
  const lines: string[] = [
    '**not comparable** — the comparability gate failed; no delta was computed and no category counts are shown.',
  ];
  for (const reason of result.comparability.blockingReasons ?? []) {
    lines.push(`- ${escapeMarkdown(reason)}`);
  }
  for (const entry of result.comparability.inputs ?? []) {
    if (entry.state === 'compatible') continue;
    lines.push(
      `- ${escapeMarkdown(entry.input)}: ${escapeMarkdown(entry.state)} (${escapeMarkdown(entry.code)}) — ${escapeMarkdown(entry.reason)}`,
    );
  }
  lines.push('');
  return lines;
}

function renderBaselineEntry(entry: ComparisonResult['entries'][number]): string {
  const before = entry.outcomeBefore !== undefined ? `${escapeMarkdown(entry.outcomeBefore)} → ` : '';
  const after = entry.outcomeAfter !== undefined ? escapeMarkdown(entry.outcomeAfter) : 'recorded';
  const rulePart = entry.ruleId !== undefined ? `${escapeMarkdown(entry.ruleId)} ` : '';
  const reasonCode = entry.reasonCode !== undefined ? ` (${escapeMarkdown(entry.reasonCode)})` : '';
  return `- ${rulePart}${before}${after} — ${escapeMarkdown(entry.reason)}${reasonCode}`;
}

function renderBaselineComparison(result: ComparisonResult): string[] {
  const lines: string[] = [`Comparison status: ${escapeMarkdown(result.status)}`, ''];
  lines.push('| Category | Count |', '| --- | --- |');
  for (const [key, label] of BASELINE_ROWS) {
    lines.push(`| ${label} | ${escapeTableCell(result.counts?.[key] ?? 0)} |`);
  }
  lines.push('');
  for (const [key, label] of BASELINE_ROWS) {
    const entries = (result.entries ?? []).filter((entry) => entry.category === key);
    if (entries.length === 0) continue;
    lines.push(`### ${label}`, '');
    for (const entry of entries) lines.push(renderBaselineEntry(entry));
    lines.push('');
  }
  return lines;
}

function renderBaseline(input: ReportViewInput): string[] {
  const lines: string[] = ['## 6. Baseline changes', ''];
  const baseline = input.baseline;
  if (baseline === undefined) {
    lines.push('No baseline supplied — no comparison performed.', '');
    return lines;
  }
  lines.push(
    `Baseline revision: ${escapeMarkdown(baseline.baselineRevision)} · current revision: ${escapeMarkdown(baseline.currentRevision)}`,
    '',
  );
  lines.push(
    ...(baseline.result.status === 'NOT_COMPARABLE'
      ? renderBaselineNotComparable(baseline.result)
      : renderBaselineComparison(baseline.result)),
  );
  return lines;
}

function renderPolicyException(exception: PolicyEvaluation['conditions'][number]['appliedExceptions'][number]): string {
  const condition = exception.condition !== undefined ? ` (${escapeMarkdown(exception.condition)})` : '';
  return `${escapeMarkdown(exception.rule)}${condition} → ${escapeMarkdown(exception.action.toUpperCase())}: ${escapeMarkdown(exception.reason)}`;
}

function renderPolicyConditionLine(condition: PolicyConditionResult): string {
  const exceptions =
    condition.appliedExceptions.length > 0
      ? `; exceptions applied: ${condition.appliedExceptions.map(renderPolicyException).join('; ')}`
      : '';
  const rules =
    condition.rules.length > 0 ? `; rules: ${condition.rules.map((rule) => escapeMarkdown(rule)).join(', ')}` : '';
  return (
    `- **${escapeMarkdown(condition.condition)}**: ${escapeMarkdown(condition.action.toUpperCase())} — matching items: ${escapeMarkdown(condition.count)}` +
    `${rules}; configured: ${escapeMarkdown(condition.configuredAction.toUpperCase())}${exceptions}`
  );
}

function renderPolicy(policy: PolicyEvaluation | undefined): string[] {
  const lines: string[] = ['## 7. Policy action', ''];
  if (policy === undefined) {
    lines.push('Policy disposition not available — policy was not evaluated.', '');
    return lines;
  }
  lines.push(
    `**Policy disposition — NOT a test outcome:** ${escapeMarkdown(policy.disposition)}`,
    '',
    'A policy disposition is not a test outcome: it does not mean a test failed; CLEAR does not mean rule verdicts passed. Underlying outcomes unchanged.',
    '',
  );
  if (policy.conditions.length === 0) {
    lines.push('No policy conditions matched.');
  } else {
    for (const condition of policy.conditions) lines.push(renderPolicyConditionLine(condition));
  }
  if (policy.incompleteAnalysis) {
    lines.push('', 'Incomplete analysis was disclosed to policy — incompleteness remains visible in sections 1 and 3.');
  }
  lines.push('');
  return lines;
}

function renderAnalysisSection(report: Json): string[] {
  const lines: string[] = ['## 1. Analysis completed', ''];
  const completeness = text(report.completeness);
  if (completeness === 'INCOMPLETE') {
    lines.push('**Analysis is INCOMPLETE — see limitations below before findings.**', '');
  } else if (completeness === 'NOT_APPLICABLE') {
    lines.push('**Completeness is NOT_APPLICABLE; see limitations below.**', '');
  }
  const analysisStatus = text(report.analysisStatus);
  if (analysisStatus === 'UNSUPPORTED' || analysisStatus === 'FAILED') {
    lines.push(`**Analysis is ${escapeMarkdown(analysisStatus)} — see limitations below.**`, '');
  }
  lines.push(
    `- analysisStatus: ${escapeMarkdown(analysisStatus)}`,
    `- evaluationStatus: ${escapeMarkdown(report.evaluationStatus)}`,
    `- completeness: ${escapeMarkdown(report.completeness)}`,
    `- schemaVersion: ${escapeMarkdown(report.schemaVersion)}`,
    `- run identity: ${escapeMarkdown(asRecord(report.run_identity).id)}`,
  );
  if (text(report.evaluationStatus) === 'FAILED') {
    lines.push('- evaluationStatus FAILED means no rule verdict exists — this is not a PASS or FAIL');
  }
  if (report.reasonCode !== undefined || report.reason !== undefined) {
    lines.push(`- ${escapeMarkdown(report.reasonCode)} — ${escapeMarkdown(report.reason)}`);
  }
  lines.push('');
  return lines;
}

function rulesEvaluatedSummary(findings: readonly Json[]): string {
  const ids = [...new Set(findings.map((finding) => text(finding.rule_id, '')))].filter((id) => id !== '').sort();
  return ids.length > 0 ? ids.join(', ') : 'none recorded';
}

function renderScopeSection(report: Json, findings: readonly Json[], testFilePath: string | undefined): string[] {
  const testType = asRecord(report.test_type);
  const config = asRecord(report.config);
  const repository = asRecord(report.repository);
  return [
    '## 2. Scope',
    '',
    `- analyzed file: ${escapeMarkdown(testFilePath ?? 'location unavailable')}`,
    `- test type: ${escapeMarkdown(testType.value)} (source: ${escapeMarkdown(testType.source)})`,
    `- analysis construct: ${escapeMarkdown(report.scope)}`,
    `- adapter: ${escapeMarkdown(report.adapter)} (decidedBy: ${escapeMarkdown(report.decidedBy)})`,
    `- rules evaluated: ${escapeMarkdown(rulesEvaluatedSummary(findings))}`,
    `- config fingerprint: ${escapeMarkdown(config.fingerprint)}`,
    `- repository: ${escapeMarkdown(repository.id)} · revision ${escapeMarkdown(repository.revision)}`,
    '',
  ];
}

function collectRunLimitations(report: Json): string[] {
  const items: string[] = [];
  const analysisStatus = text(report.analysisStatus);
  if (analysisStatus !== 'SUCCESS') items.push(`${analysisStatus} — analysis did not complete normally`);
  if (text(report.evaluationStatus) === 'FAILED') {
    items.push('evaluationStatus FAILED — the engine produced no rule verdict');
  }
  const completeness = text(report.completeness);
  if (completeness !== 'COMPLETE') items.push(`${completeness} — evidence collection is not complete`);
  if (report.reasonCode !== undefined || report.reason !== undefined) {
    items.push(`${text(report.reasonCode)} — ${text(report.reason)}`);
  }
  return items;
}

function collectEvidenceLimitations(report: Json): string[] {
  const items: string[] = [];
  const evidenceMaps: Array<[string, Json]> = [['file', asRecord(report.evidence)]];
  for (const raw of asArray(report.testResults)) {
    const testResult = asRecord(raw);
    evidenceMaps.push([text(asRecord(testResult.test).id, 'test'), asRecord(testResult.evidence)]);
  }
  for (const [scopeKey, map] of evidenceMaps) {
    for (const [type, raw] of Object.entries(map)) {
      const record = asRecord(raw);
      const coverage = asRecord(record.coverage).status;
      if (record.availability !== 'KNOWN' || coverage !== 'COMPLETE' || record.reason !== undefined) {
        const scopeSuffix = scopeKey !== 'file' ? ` (${scopeKey})` : '';
        const reasonSuffix = record.reason !== undefined ? ` — ${text(record.reason)}` : '';
        items.push(
          `evidence ${type}${scopeSuffix}: availability ${text(record.availability)}; coverage ${text(coverage)}${reasonSuffix}`,
        );
      }
    }
  }
  return items;
}

function collectFindingLimitations(findings: readonly Json[]): string[] {
  const items: string[] = [];
  for (const finding of findings) {
    for (const raw of asArray(asRecord(finding.evaluation).limitations)) {
      const limitation = asRecord(raw);
      const code = limitation.reason_code !== undefined ? ` (${text(limitation.reason_code)})` : '';
      const detail = limitation.detail !== undefined ? ` — ${text(limitation.detail)}` : '';
      items.push(`rule ${text(finding.rule_id)}: ${text(limitation.kind)}${code}${detail}`);
    }
  }
  return items;
}

function collectLimitations(report: Json, findings: readonly Json[]): string[] {
  const items = collectRunLimitations(report);
  for (const [name, status] of Object.entries(asRecord(report.capabilities))) {
    items.push(`capability ${name}: ${text(status)}`);
  }
  items.push(...collectEvidenceLimitations(report), ...collectFindingLimitations(findings));
  return items;
}

function renderLimitationsSection(report: Json, findings: readonly Json[]): string[] {
  const lines: string[] = ['## 3. Limitations', ''];
  const limitations = collectLimitations(report, findings);
  if (limitations.length === 0) lines.push('No analysis limitations recorded.');
  else for (const item of limitations) lines.push(`- ${escapeMarkdown(item)}`);
  lines.push('');
  return lines;
}

function renderEvidenceSection(): string[] {
  return [
    '## 5. Evidence',
    '',
    'Per-finding evidence observed, evidence not available and provenance are recorded in the JSON report and the HTML report.',
    '',
  ];
}

function renderFooter(): string[] {
  return [
    '---',
    '',
    'Local, offline, sensitive artifact. This report may contain file paths, test names, or source excerpts. It is not uploaded by CheckTest; retention is controlled by the local filesystem or CI artifact store that receives it. Do not commit generated reports.',
    '',
  ];
}

function renderHeader(report: Json): string[] {
  const testFile = repoRelativePath(asRecord(report.test).file);
  const runId = asRecord(report.run_identity).id;
  const title = typeof runId === 'string' ? runId : (testFile?.path ?? 'report');
  return [`# CheckTest report — ${escapeMarkdown(title)}`, ''];
}

function malformedMarkdown(message: string): string {
  return '# CheckTest report\n\n' + '## Report could not be rendered\n\n' + `${escapeMarkdown(message)}\n`;
}

/** Render the concise Markdown summary (deterministic; no clock/timestamps). */
export function toMarkdown(input: ReportViewInput): string {
  const parsed = parseReportForView(input.report);
  if (!parsed.ok) return malformedMarkdown(parsed.message);
  const report = parsed.report;
  const findings = asArray(report.ruleResults).filter((entry): entry is Json => isRecord(entry));
  const rulesById = new Map<string, { name?: string }>();
  for (const rule of input.rules ?? []) rulesById.set(rule.id, rule);
  const testFilePath = repoRelativePath(asRecord(report.test).file)?.path;
  return [
    ...renderHeader(report),
    ...renderAnalysisSection(report),
    ...renderScopeSection(report, findings, testFilePath),
    ...renderLimitationsSection(report, findings),
    ...renderFindings(report, findings, rulesById),
    ...renderEvidenceSection(),
    ...renderBaseline(input),
    ...renderPolicy(input.policy),
    ...renderFooter(),
  ].join('\n');
}
