/**
 * Local HTML report reporter (P6.2; docs/report-viewer-spec.md §1–§9;
 * roadmap §6.2/§6.3/§6.7/§6.8).
 *
 * Presentation ONLY: this module renders the EXISTING JSON report envelope
 * (`toJson` output) plus optional recorded policy/baseline results. It never
 * evaluates a rule, recomputes a comparison or disposition, reads a source file
 * or decides anything — no second interpretation engine (§7.1/§6.4).
 *
 * Offline and dependency-free: one self-contained HTML string with inline
 * static CSS and static generator scripts (filtering + location check). No
 * network requests, no telemetry, no hosted account, no runtime dependency.
 *
 * Security (§3/§7):
 *   - every dynamic value is HTML-escaped at render time (`escapeHtml`);
 *   - the only script/style content is the generator's own static script
 *     constants — report data never reaches a script block; the generation-time
 *     repo root is embedded as a constant used only for the runtime location
 *     check (G1, D-20261218-5);
 *   - no untrusted source is rendered as markup or executable content (no
 *     inline event handlers, no javascript:/data: targets, no iframe/SVG);
 *   - source links are validated repo-relative paths only; traversal, absolute
 *     host paths and generated/external directories degrade to text markers;
 *   - no secrets are added: only report-envelope data (already secret-free by
 *     contract) plus schema-named policy/baseline records.
 *
 * Determinism: no clock, no timestamps, no randomness — identical input and
 * working directory yield byte-identical output (the embedded repo root is the
 * only environment-dependent value).
 */

import { relative } from 'path';
import type { ComparisonResult } from '../baseline/compare';
import type { RuleMetadata } from '../core/rule';
import type { PolicyEvaluation } from '../policy/types';

/** Recorded baseline comparison input (P6.4 may wire this into a view). */
export interface BaselineViewInput {
  baselineRevision?: string;
  currentRevision?: string;
  result: ComparisonResult;
}

/** Input to the HTML / Markdown report renderers. */
export interface ReportViewInput {
  /** The existing JSON report envelope (string or parsed object). */
  report: string | Record<string, unknown>;
  /** Rule metadata (for rule names and required evidence types). */
  rules?: readonly RuleMetadata[];
  /** Recorded policy evaluation from `src/policy` (absent = not evaluated). */
  policy?: PolicyEvaluation;
  /** Recorded baseline comparison from `src/baseline` (absent = none). */
  baseline?: BaselineViewInput;
}

type Json = Record<string, any>;

/** Message used for the clear malformed-report fail-safe state (§8). */
export const MALFORMED_REPORT_MESSAGE = 'The report data could not be rendered: malformed or unknown report shape.';

/** HTML text/attribute escaping for every dynamic value (§3). */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = 'not recorded'): string {
  if (value === undefined || value === null || value === '') return fallback;
  return String(value);
}

function esc(value: unknown, fallback = 'not recorded'): string {
  return escapeHtml(text(value, fallback));
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** Parse and shape-check the report envelope; malformed input fails safely (§8). */
export function parseReportForView(
  input: string | Record<string, unknown>,
): { ok: true; report: Json } | { ok: false; message: string } {
  let parsed: unknown = input;
  if (typeof input === 'string') {
    try {
      parsed = JSON.parse(input);
    } catch {
      return { ok: false, message: MALFORMED_REPORT_MESSAGE };
    }
  }
  if (!isRecord(parsed)) return { ok: false, message: MALFORMED_REPORT_MESSAGE };
  if (typeof parsed.analysisStatus !== 'string' || !Array.isArray(parsed.ruleResults)) {
    return { ok: false, message: MALFORMED_REPORT_MESSAGE };
  }
  if (parsed.testResults !== undefined && !Array.isArray(parsed.testResults)) {
    return { ok: false, message: MALFORMED_REPORT_MESSAGE };
  }
  if (parsed.evidence !== undefined && !isRecord(parsed.evidence)) {
    return { ok: false, message: MALFORMED_REPORT_MESSAGE };
  }
  return { ok: true, report: parsed as Json };
}

/**
 * Validate a displayed path as repo-relative (§3): absolute host paths and
 * traversal segments are rejected (undefined = unavailable). Generated/external
 * directories are shown as text but never linked.
 */
export interface RepoRelativePath {
  path: string;
  linkable: boolean;
}

const NON_LINKABLE_SEGMENTS = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.git',
  '.checktest',
  '.nyc_output',
  '.stryker-tmp',
  '.cache',
]);

export function repoRelativePath(file: unknown): RepoRelativePath | undefined {
  if (typeof file !== 'string' || file.trim() === '') return undefined;
  let raw = file.replace(/\\/g, '/');
  const hasUriScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw) && !/^[A-Za-z]:\//.test(raw);
  if (hasUriScheme || raw.startsWith('//')) return undefined;
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) {
    const rel = relative(process.cwd(), file).split('\\').join('/');
    if (rel === '' || rel === '.' || rel.startsWith('/') || rel === '..' || rel.startsWith('../')) return undefined;
    if (/^[A-Za-z]:\//.test(rel)) return undefined;
    if (rel.startsWith('./')) raw = rel.slice(2);
    else raw = rel;
  }
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') return undefined;
    segments.push(segment);
  }
  if (segments.length === 0) return undefined;
  return {
    path: segments.join('/'),
    linkable: !segments.some((segment) => NON_LINKABLE_SEGMENTS.has(segment)),
  };
}

const LOCATION_UNAVAILABLE = '<span class="location location-unavailable">location unavailable</span>';

/** Render one source location with reliability markers (§3). */
export function renderLocation(file: unknown, line: unknown, approximate = false): string {
  const repo = repoRelativePath(file);
  if (repo === undefined) return LOCATION_UNAVAILABLE;
  const pathEsc = escapeHtml(repo.path);
  const validLine = typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined;
  let label: string;
  if (validLine === undefined) {
    label = pathEsc;
  } else if (approximate) {
    label = `${pathEsc} <span class="reliability-marker">~line ${validLine} (approximate)</span>`;
  } else {
    label = `${pathEsc} <span class="line">line ${validLine}</span>`;
  }
  if (!repo.linkable) {
    return `<span class="location location-not-linked">${label} <span class="reliability-marker">(not linked: generated or external path)</span></span>`;
  }
  const urlPath = repo.path.split('/').map(encodeURIComponent).join('/');
  const href = validLine !== undefined && !approximate ? `${urlPath}#L${validLine}` : urlPath;
  return `<span class="location"><a href="${escapeHtml(href)}">${label}</a></span>`;
}

/** One documented meaning per reason code (docs/provenance-contract.md §5.2). */
const REASON_CODE_MEANINGS: Readonly<Record<string, string>> = {
  RULE_NOT_APPLICABLE: "Concrete test type is outside the rule's applies_to.",
  TEST_TYPE_UNKNOWN: 'Test type is UNKNOWN, so applicability cannot be decided (never N/A).',
  ANALYSIS_UNSUPPORTED: 'Applicable rule, but analysisStatus is UNSUPPORTED.',
  REQUIRED_EVIDENCE_MISSING:
    'A required evidence type is absent from the scope evidence map — no signal collected, not a zero.',
  EVIDENCE_INCOMPLETE:
    "Present required evidence is below the rule's minimum completeness, or a signal count is not a finite integer ≥ 0.",
  EVIDENCE_UNAVAILABLE: 'Required evidence availability is UNKNOWN or NOT_APPLICABLE — signal unknown, never absent.',
  EVIDENCE_CONFLICTING: 'Required evidence carries recorded conflicts.',
  THRESHOLD_SATISFIED: 'Numeric metric met pass_at_least on sufficient evidence.',
  THRESHOLD_NOT_SATISFIED: 'Numeric metric met fail_at_most on KNOWN, non-conflicting, COMPLETE evidence.',
  THRESHOLD_INCONCLUSIVE: 'Numeric value is between the thresholds, or non-numeric (threshold not applied).',
  INCOMPLETE_EVIDENCE_BLOCKS_NEGATIVE:
    'Value met fail_at_most but collection is not COMPLETE; an incomplete scan cannot prove a negative verdict.',
  NO_UNESTABLISHED_ASSERTIONS: 'Unestablished-assertion count is 0.',
  EXECUTION_PROOF_ESTABLISHED: 'An admissible execution_proof establishes the unestablished assertions.',
  UNESTABLISHED_ASSERTIONS_PRESENT: 'Unestablished-assertion count > 0 with no admissible execution proof.',
  EXECUTION_PROOF_NOT_ADMISSIBLE: 'An execution_proof record is present but fails admissibility preconditions.',
  NO_UNCLASSIFIED_CONSTRUCTS: 'Unclassified-construct count is 0.',
  UNCLASSIFIED_CONSTRUCTS_PRESENT: 'Unclassified-construct count > 0 — never FAIL (transparency rule).',
  NO_MOCK_INTERCEPTION_UNVERIFIED: 'Mock-interception-unverified count is 0 (including kill-switch off).',
  MOCK_INTERCEPTION_UNVERIFIED_PRESENT:
    'Mock-interception-unverified count > 0 (the flag does not prove the patch fails).',
  MUTATION_SCORE_UNAVAILABLE: 'Mutation score is not computable from the record (score missing/non-numeric).',
  EXTERNAL_EVIDENCE_MISSING: 'No external coverage/mutation evidence supplied — freshness undecidable.',
  EXTERNAL_FRESHNESS_UNDECIDABLE: 'Present external evidence is not KNOWN — freshness undecidable.',
  EXTERNAL_FRESHNESS_DECIDABLE: 'All present external coverage/mutation records are KNOWN.',
};

interface EvidenceEntry {
  type: string;
  id: string;
  record: Json;
  scopeKey: string;
}

interface EvidenceIndex {
  byId: Map<string, EvidenceEntry>;
  byScope: Map<string, Map<string, EvidenceEntry>>;
}

function buildEvidenceIndex(report: Json): EvidenceIndex {
  const byId = new Map<string, EvidenceEntry>();
  const byScope = new Map<string, Map<string, EvidenceEntry>>();
  const add = (scopeKey: string, type: string, raw: unknown): void => {
    if (!isRecord(raw)) return;
    const id = typeof raw.evidence_id === 'string' ? raw.evidence_id : `${scopeKey}:${type}`;
    const entry: EvidenceEntry = { type, id, record: raw, scopeKey };
    byId.set(id, entry);
    let scopeMap = byScope.get(scopeKey);
    if (scopeMap === undefined) {
      scopeMap = new Map<string, EvidenceEntry>();
      byScope.set(scopeKey, scopeMap);
    }
    scopeMap.set(type, entry);
  };
  const fileEvidence = asRecord(report.evidence);
  for (const type of Object.keys(fileEvidence)) add('file', type, fileEvidence[type]);
  for (const rawTest of asArray(report.testResults)) {
    const testResult = asRecord(rawTest);
    const testId = text(asRecord(testResult.test).id, 'test');
    const testEvidence = asRecord(testResult.evidence);
    for (const type of Object.keys(testEvidence)) add(testId, type, testEvidence[type]);
  }
  return { byId, byScope };
}

function resolveFindingEvidence(finding: Json, index: EvidenceIndex): EvidenceEntry[] {
  const seen = new Set<string>();
  const out: EvidenceEntry[] = [];
  for (const ref of asArray(finding.evidence_refs)) {
    if (typeof ref !== 'string') continue;
    const entry = index.byId.get(ref);
    if (entry !== undefined && !seen.has(entry.id)) {
      seen.add(entry.id);
      out.push(entry);
    }
  }
  if (out.length === 0) {
    const scopeKey = typeof finding.test_id === 'string' ? finding.test_id : 'file';
    const scopeMap = index.byScope.get(scopeKey) ?? index.byScope.get('file');
    for (const type of asArray(finding.evidence)) {
      if (typeof type !== 'string') continue;
      const entry = scopeMap?.get(type);
      if (entry !== undefined && !seen.has(entry.id)) {
        seen.add(entry.id);
        out.push(entry);
      }
    }
  }
  return out;
}

function recordValueText(record: Json): string {
  const availability = record.availability;
  const value = record.value;
  if (value === null || value === undefined) {
    if (availability === 'UNKNOWN') return 'not established (availability UNKNOWN; not a zero)';
    if (availability === 'NOT_APPLICABLE') return 'not applicable';
    return 'null';
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function describeEvidenceAvailability(record: Json): string {
  switch (record.availability) {
    case 'KNOWN':
      return 'The collector recorded this value as KNOWN.';
    case 'UNKNOWN':
      return 'The value was not established (availability UNKNOWN) — missing evidence is never a zero or a negative result.';
    case 'NOT_APPLICABLE':
      return 'This evidence is not applicable to this subject.';
    default:
      return `Availability recorded as ${text(record.availability)}.`;
  }
}

function renderEvidenceItem(entry: EvidenceEntry): string {
  const record = entry.record;
  const coverage = asRecord(record.coverage);
  const loc = isRecord(record.location) ? record.location : undefined;
  const parts: string[] = [
    `value: ${escapeHtml(recordValueText(record))}`,
    `availability: ${esc(record.availability)}`,
    `coverage: ${esc(coverage.status)}`,
    `provenance: ${esc(record.provenance)}`,
  ];
  if (record.origin !== undefined) parts.push(`origin: ${esc(record.origin)}`);
  if (record.evidenceStrength !== undefined) parts.push(`strength: ${esc(record.evidenceStrength)}`);
  parts.push(`source: ${esc(record.source)} v${esc(record.collector_version)}`);
  if (record.reason !== undefined) parts.push(`reason: ${esc(record.reason)}`);
  let locationHtml = '';
  if (loc !== undefined) {
    locationHtml = `; location: ${renderLocation(loc.file, loc.line, loc.approximate === true)}`;
  }
  return (
    `<li><strong>${esc(entry.type)}</strong>: ${parts.join('; ')}${locationHtml}. ` +
    `${escapeHtml(describeEvidenceAvailability(record))}</li>`
  );
}

function ruleMetadataById(rules: readonly RuleMetadata[] | undefined): Map<string, RuleMetadata> {
  const map = new Map<string, RuleMetadata>();
  for (const rule of rules ?? []) map.set(rule.id, rule);
  return map;
}

function testResultMap(report: Json): Map<string, Json> {
  const map = new Map<string, Json>();
  for (const raw of asArray(report.testResults)) {
    const testResult = asRecord(raw);
    const id = asRecord(testResult.test).id;
    if (typeof id === 'string') map.set(id, testResult);
  }
  return map;
}

interface FindingContext {
  report: Json;
  rule: RuleMetadata | undefined;
  evidenceIndex: EvidenceIndex;
  testById: Map<string, Json>;
}

interface FindingSubjectInfo {
  fileValue: string;
  testValue: string;
}

function subjectInfo(finding: Json, test: Json | undefined, report: Json): FindingSubjectInfo {
  const identity = asRecord(finding.finding_identity);
  const identitySubject = asRecord(identity.subject);
  const location = isRecord(finding.location) ? finding.location : undefined;
  const testId = typeof finding.test_id === 'string' ? finding.test_id : undefined;
  const candidates: unknown[] = [
    location?.file,
    identitySubject.file,
    test !== undefined && typeof test.id === 'string' ? test.id.split('#')[0] : undefined,
    asRecord(report.test).file,
  ];
  let fileValue = 'location unavailable';
  for (const candidate of candidates) {
    const repo = repoRelativePath(candidate);
    if (repo !== undefined) {
      fileValue = repo.path;
      break;
    }
  }
  const testName =
    test !== undefined && typeof test.name === 'string' && test.name !== ''
      ? test.name
      : typeof identitySubject.name === 'string' && identitySubject.name !== ''
        ? identitySubject.name
        : undefined;
  const testValue = testName ?? testId ?? 'file-level';
  return { fileValue, testValue };
}

function renderSubjectLocation(finding: Json, ctx: FindingContext, test: Json | undefined): string {
  const { report } = ctx;
  const location = isRecord(finding.location) ? finding.location : undefined;
  if (location !== undefined) {
    return `<div class="subject-location">${renderLocation(location.file, location.line, location.approximate === true)}</div>`;
  }
  if (test !== undefined) {
    const testFile = typeof test.id === 'string' ? test.id.split('#')[0] : undefined;
    return `<div class="subject-location">${renderLocation(testFile ?? asRecord(report.test).file, test.line)}</div>`;
  }
  const repo = repoRelativePath(asRecord(report.test).file);
  if (repo === undefined) return `<div class="subject-location">${LOCATION_UNAVAILABLE}</div>`;
  const pathEsc = escapeHtml(repo.path);
  const linked = repo.linkable
    ? `<a href="${escapeHtml(repo.path.split('/').map(encodeURIComponent).join('/'))}">${pathEsc}</a>`
    : pathEsc;
  return `<div class="subject-location">${linked} <span class="reliability-marker">location unavailable (no recorded line)</span></div>`;
}

function renderSubjectTestDetails(test: Json): string[] {
  const details: string[] = [];
  if (test.name !== undefined) details.push(`test name: ${esc(test.name)}`);
  if (test.declaration !== undefined) details.push(`declaration: ${esc(test.declaration)}`);
  if (test.line !== undefined) details.push(`declaration line: ${esc(test.line)}`);
  if (test.test_case !== undefined) details.push(`test_case: ${esc(test.test_case)}`);
  if (test.framework !== undefined) details.push(`framework: ${esc(test.framework)}`);
  return details;
}

function renderSubjectIdentityDetails(identitySubject: Json): string[] {
  const details: string[] = [];
  if (identitySubject.framework !== undefined) details.push(`framework: ${esc(identitySubject.framework)}`);
  if (identitySubject.kind !== undefined) details.push(`kind: ${esc(identitySubject.kind)}`);
  if (Array.isArray(identitySubject.suite) && identitySubject.suite.length > 0) {
    details.push(`suite: ${esc(identitySubject.suite.join(' > '))}`);
  }
  if (identitySubject.name !== undefined) details.push(`subject name: ${esc(identitySubject.name)}`);
  if (identitySubject.test_case !== undefined) details.push(`subject test_case: ${esc(identitySubject.test_case)}`);
  return details;
}

function renderSubjectField(finding: Json, ctx: FindingContext): string {
  const { testById } = ctx;
  const identitySubject = asRecord(asRecord(finding.finding_identity).subject);
  const testId = typeof finding.test_id === 'string' ? finding.test_id : undefined;
  const testResult = testId !== undefined ? testById.get(testId) : undefined;
  const test = testResult !== undefined ? asRecord(testResult.test) : undefined;
  const parts: string[] = [renderSubjectLocation(finding, ctx, test)];
  const details: string[] = [
    ...(test !== undefined ? renderSubjectTestDetails(test) : []),
    ...(testId !== undefined ? [`test_id: ${esc(testId)}`] : []),
    ...renderSubjectIdentityDetails(identitySubject),
  ];
  if (details.length > 0) parts.push(`<ul>${details.map((line) => `<li>${line}</li>`).join('')}</ul>`);
  return parts.join('');
}

function renderOutcomeField(finding: Json, evaluationStatus: string): string {
  const outcome = typeof finding.result === 'string' ? finding.result : 'not recorded';
  const evaluation = asRecord(finding.evaluation);
  const code = evaluation.reason_code;
  const limitationKinds = asArray(evaluation.limitations)
    .map((entry) => asRecord(entry).kind)
    .filter((kind): kind is string => typeof kind === 'string');
  const notes: string[] = [];
  if (evaluationStatus === 'FAILED') {
    notes.push(
      '<p>evaluationStatus: FAILED — the rule was not evaluated and no verdict exists. This is not a PASS or FAIL.</p>',
    );
  }
  if (evaluation.sufficiency === 'NOT_EVALUATED') {
    notes.push(
      `<p>Evaluation sufficiency: NOT_EVALUATED — the rule was not evaluated${code !== undefined ? ` (reason code ${esc(code)})` : ''}.</p>`,
    );
  }
  switch (outcome) {
    case 'PASS':
      notes.push('<p>PASS — the pass condition was supported by the recorded evidence.</p>');
      break;
    case 'FAIL':
      notes.push('<p>FAIL — the failure condition was supported by the recorded evidence.</p>');
      break;
    case 'INDETERMINATE':
      notes.push(
        `<p>INDETERMINATE — the rule could not reach a confident verdict; deciding reason code: ${esc(code)}` +
          `${limitationKinds.length > 0 ? `; limitation kinds: ${esc(limitationKinds.join(', '))}` : ''}. ` +
          'This is never shown as PASS or FAIL.</p>',
      );
      break;
    case 'N/A':
      notes.push('<p>N/A — the rule does not apply to this subject (not applicable; never a pass).</p>');
      break;
    default:
      notes.push(`<p>Outcome recorded as ${esc(outcome)}.</p>`);
  }
  return `<span class="outcome badge outcome-${slug(outcome)}">${esc(outcome)}</span>${notes.join('')}`;
}

function scopeEvidenceMap(finding: Json, index: EvidenceIndex): Map<string, EvidenceEntry> {
  const scopeKey = typeof finding.test_id === 'string' ? finding.test_id : 'file';
  return index.byScope.get(scopeKey) ?? index.byScope.get('file') ?? new Map<string, EvidenceEntry>();
}

function renderEvidenceObservedField(entries: EvidenceEntry[]): string {
  if (entries.length === 0) return '<p>No evidence records referenced by this finding.</p>';
  return `<ul>${entries.map(renderEvidenceItem).join('')}</ul>`;
}

function requiredEvidenceTypes(finding: Json, rule: RuleMetadata | undefined): readonly string[] {
  if (rule !== undefined) return rule.required_evidence as readonly string[];
  return asArray(finding.evidence).filter((entry): entry is string => typeof entry === 'string');
}

function describeRequiredEvidence(type: string, entry: EvidenceEntry | undefined): string | undefined {
  if (entry === undefined) {
    return `<li><strong>missing</strong> required evidence: ${esc(type)} — no record collected (not available; not a zero).</li>`;
  }
  const record = entry.record;
  const reason = record.reason !== undefined ? ` — ${esc(record.reason)}` : '';
  if (record.availability === 'UNKNOWN') {
    return `<li><strong>not available</strong>: ${esc(type)} — availability UNKNOWN${reason} (not a zero; never a negative result).</li>`;
  }
  if (record.availability === 'NOT_APPLICABLE') {
    return `<li><strong>not applicable</strong>: ${esc(type)} — availability NOT_APPLICABLE${reason}.</li>`;
  }
  return undefined;
}

const REPORTED_LIMITATION_KINDS = new Set(['missing', 'unavailable', 'unsupported', 'stale']);

function describeEvaluationLimitation(limitation: Json): string | undefined {
  const kind = typeof limitation.kind === 'string' ? limitation.kind : undefined;
  if (kind === undefined || !REPORTED_LIMITATION_KINDS.has(kind)) return undefined;
  const reasonCode = limitation.reason_code !== undefined ? ` (${esc(limitation.reason_code)})` : '';
  const detail = limitation.detail !== undefined ? ` — ${esc(limitation.detail)}` : '';
  const evidenceRef = limitation.evidence_ref !== undefined ? ` [evidence_ref: ${esc(limitation.evidence_ref)}]` : '';
  return `<li><strong>${esc(kind)}</strong>${reasonCode}${detail}${evidenceRef}</li>`;
}

function renderEvidenceNotAvailableField(finding: Json, ctx: FindingContext): string {
  const items: string[] = [];
  const scopeEvidence = scopeEvidenceMap(finding, ctx.evidenceIndex);
  for (const type of requiredEvidenceTypes(finding, ctx.rule)) {
    const described = describeRequiredEvidence(type, scopeEvidence.get(type));
    if (described !== undefined) items.push(described);
  }
  for (const rawLimitation of asArray(asRecord(finding.evaluation).limitations)) {
    const described = describeEvaluationLimitation(asRecord(rawLimitation));
    if (described !== undefined) items.push(described);
  }
  if (items.length === 0) return '<p>No missing or unavailable evidence recorded.</p>';
  return `<ul>${items.join('')}</ul>`;
}

function renderReasonCodeField(finding: Json): string {
  const evaluation = asRecord(finding.evaluation);
  const code = typeof evaluation.reason_code === 'string' ? evaluation.reason_code : undefined;
  const parts: string[] = [];
  if (code === undefined) {
    parts.push('<p>Reason code: not recorded.</p>');
  } else {
    const meaning = REASON_CODE_MEANINGS[code];
    parts.push(`<p><code>${escapeHtml(code)}</code></p>`);
    parts.push(
      `<p>${escapeHtml(meaning ?? 'No documented meaning for this code — treat it as unknown and never infer semantics from its spelling.')}</p>`,
    );
  }
  if (evaluation.applicability !== undefined || evaluation.sufficiency !== undefined) {
    parts.push(`<p>Applicability: ${esc(evaluation.applicability)} · Sufficiency: ${esc(evaluation.sufficiency)}</p>`);
  }
  return parts.join('');
}

function renderRuleExplanationField(finding: Json, rule: RuleMetadata | undefined): string {
  const description = text(finding.description, rule?.description ?? '');
  const rationale = text(finding.rationale, rule?.rationale ?? '');
  const limitations = text(finding.limitations, rule?.limitations ?? '');
  const docsUrl = text(finding.docsUrl, rule?.docsUrl ?? '');
  const items: string[] = [];
  if (description !== '') items.push(`<li><strong>Description:</strong> ${escapeHtml(description)}</li>`);
  if (rationale !== '') items.push(`<li><strong>Rationale:</strong> ${escapeHtml(rationale)}</li>`);
  if (limitations !== '') items.push(`<li><strong>Rule limitations:</strong> ${escapeHtml(limitations)}</li>`);
  const parts: string[] = [];
  if (items.length === 0) {
    parts.push('<p>No rule-authored explanation recorded.</p>');
  } else {
    parts.push(`<ul>${items.join('')}</ul>`);
  }
  if (docsUrl !== '') {
    parts.push(
      `<p>Documentation reference (not linked offline): <span class="docs-url">${escapeHtml(docsUrl)}</span></p>`,
    );
  }
  parts.push(
    '<p class="rule-authored-note">Rule-authored text, verbatim: the viewer does not generate or rewrite explanations and does not invent evidence or change outcomes.</p>',
  );
  return parts.join('');
}

function renderProvenanceField(finding: Json, ctx: FindingContext): string {
  const { report, rule, evidenceIndex } = ctx;
  const evidenceEntries = resolveFindingEvidence(finding, evidenceIndex);
  const firstRecord = evidenceEntries[0]?.record ?? asRecord(report.evidence).assertion_count;
  const evidenceOrigin = firstRecord !== undefined && firstRecord !== null ? firstRecord.origin : undefined;
  const collectorSource = firstRecord !== undefined && firstRecord !== null ? firstRecord.source : undefined;
  const collectorVersion =
    firstRecord !== undefined && firstRecord !== null ? firstRecord.collector_version : undefined;
  const config = asRecord(report.config);
  const repository = asRecord(report.repository);
  const runIdentity = asRecord(report.run_identity);
  const identity = asRecord(finding.finding_identity);
  const items: string[] = [];
  const add = (label: string, value: unknown): void => {
    if (value === undefined || value === null || value === '') {
      items.push(`<li><strong>${escapeHtml(label)}:</strong> not recorded</li>`);
    } else {
      items.push(`<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(String(value))}</li>`);
    }
  };
  add('evidence origin', evidenceOrigin !== undefined ? evidenceOrigin : finding.provenance);
  add('collector / adapter', report.adapter ?? collectorSource);
  add('collector version', collectorVersion);
  add('rule version', finding.ruleVersion ?? rule?.version);
  add('rule status', finding.ruleStatus);
  add('config fingerprint', config.fingerprint);
  add('repository revision', repository.revision);
  add('repository id', repository.id);
  add('run identity', runIdentity.id);
  add('run revision pinned', runIdentity.revPinned === undefined ? undefined : String(runIdentity.revPinned));
  add('schema version', report.schemaVersion);
  add('test identity', finding.test_id);
  add('finding identity status', identity.status);
  add('finding identity basis', identity.basis);
  add('finding identity confidence', identity.confidence);
  add('finding id', identity.finding_id);
  return `<ul>${items.join('')}</ul>`;
}

function renderRelevantLimitationsField(finding: Json): string {
  const limitations = asArray(asRecord(finding.evaluation).limitations);
  const parts: string[] = [];
  if (limitations.length === 0) {
    parts.push('<p>No evaluation limitations recorded for this finding.</p>');
  } else {
    const items = limitations.map((raw) => {
      const limitation = asRecord(raw);
      return (
        `<li><strong>${esc(limitation.kind)}</strong>` +
        `${limitation.reason_code !== undefined ? ` (${esc(limitation.reason_code)})` : ''}` +
        `${limitation.detail !== undefined ? ` — ${esc(limitation.detail)}` : ''}` +
        `${limitation.evidence_ref !== undefined ? ` [evidence_ref: ${esc(limitation.evidence_ref)}]` : ''}</li>`
      );
    });
    parts.push(`<ul>${items.join('')}</ul>`);
  }
  parts.push(
    '<p class="limitations-note">Evaluation limitations (above) are distinct from the static rule-authored limitations in the rule explanation.</p>',
  );
  return parts.join('');
}

function renderFindingDetail(finding: Json, index: number, ctx: FindingContext): string {
  const ruleId = text(finding.rule_id);
  const ruleName = ctx.rule?.name;
  const testResult = typeof finding.test_id === 'string' ? ctx.testById.get(finding.test_id) : undefined;
  const evaluationStatus = text(
    testResult !== undefined ? asRecord(testResult).evaluationStatus : ctx.report.evaluationStatus,
    'not recorded',
  );
  const fields: Array<[string, string]> = [
    [
      'Rule name and ID',
      `<p><strong>${esc(ruleName, 'rule name not recorded')}</strong> — <code>${escapeHtml(ruleId)}</code></p>`,
    ],
    ['Outcome', renderOutcomeField(finding, evaluationStatus)],
    ['Subject', renderSubjectField(finding, ctx)],
    ['Evidence observed', renderEvidenceObservedField(resolveFindingEvidence(finding, ctx.evidenceIndex))],
    ['Evidence not available', renderEvidenceNotAvailableField(finding, ctx)],
    ['Reason code', renderReasonCodeField(finding)],
    ['Rule-specific explanation', renderRuleExplanationField(finding, ctx.rule)],
    ['Provenance', renderProvenanceField(finding, ctx)],
    ['Relevant limitations', renderRelevantLimitationsField(finding)],
  ];
  return (
    `<dl class="finding-fields">` +
    fields.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`).join('') +
    `</dl>`
  );
}

function renderFindingRow(finding: Json, index: number, ctx: FindingContext, info: FindingSubjectInfo): string {
  const ruleId = text(finding.rule_id);
  const outcome = text(finding.result);
  const ctxWithTest = ctx;
  const summarySubject =
    info.testValue === 'file-level' ? esc(info.fileValue) : `${esc(info.fileValue)} — ${esc(info.testValue)}`;
  return (
    `<article class="finding" id="finding-${index + 1}" ` +
    `data-file="${escapeHtml(info.fileValue)}" data-test="${escapeHtml(info.testValue)}" ` +
    `data-rule="${escapeHtml(ruleId)}" data-outcome="${escapeHtml(outcome)}">` +
    `<details class="finding-detail">` +
    `<summary><span class="summary-rule">${escapeHtml(ruleId)}</span> ` +
    `<span class="badge outcome-${slug(outcome)}">${escapeHtml(outcome)}</span> ` +
    `<span class="summary-subject">${summarySubject}</span></summary>` +
    `<h3>Finding ${index + 1} — ${escapeHtml(ruleId)}</h3>` +
    renderFindingDetail(finding, index, ctxWithTest) +
    `</details></article>`
  );
}

function optionList(values: readonly string[], allLabel: string): string {
  const options = [`<option value="">${escapeHtml(allLabel)}</option>`];
  for (const value of values) {
    options.push(`<option value="${escapeHtml(value)}">${escapeHtml(value)}</option>`);
  }
  return options.join('');
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const OUTCOME_ORDER = ['PASS', 'FAIL', 'INDETERMINATE', 'N/A'] as const;

function renderFindingsSection(
  report: Json,
  findings: readonly Json[],
  rulesById: Map<string, RuleMetadata>,
  evidenceIndex: EvidenceIndex,
  testById: Map<string, Json>,
): string {
  if (findings.length === 0) {
    return (
      `<section id="section-findings" aria-labelledby="heading-findings">` +
      `<h2 id="heading-findings">4. Findings</h2>` +
      `<p class="empty-state">No findings recorded in this report.</p>` +
      `</section>`
    );
  }
  const counts: Record<string, number> = { PASS: 0, FAIL: 0, INDETERMINATE: 0, 'N/A': 0 };
  for (const finding of findings) {
    const outcome = text(finding.result, '');
    if (outcome in counts) counts[outcome] += 1;
  }
  const infos = findings.map((finding) => {
    const testId = typeof finding.test_id === 'string' ? finding.test_id : undefined;
    const testResult = testId !== undefined ? testById.get(testId) : undefined;
    const test = testResult !== undefined ? asRecord(testResult.test) : undefined;
    return subjectInfo(finding, test, report);
  });
  const fileValues = uniqueSorted(infos.map((info) => info.fileValue));
  const testValues = uniqueSorted(infos.map((info) => info.testValue));
  const ruleValues = uniqueSorted(findings.map((finding) => text(finding.rule_id)));
  const rows = findings
    .map((finding, index) => {
      const ruleId = text(finding.rule_id);
      const ctx: FindingContext = {
        report,
        rule: rulesById.get(ruleId),
        evidenceIndex,
        testById,
      };
      return renderFindingRow(finding, index, ctx, infos[index]);
    })
    .join('');
  return (
    `<section id="section-findings" aria-labelledby="heading-findings">` +
    `<h2 id="heading-findings">4. Findings</h2>` +
    `<p class="counts" id="outcome-counts">Outcome counts (plain counts, no score): ` +
    `PASS ${counts.PASS} · FAIL ${counts.FAIL} · INDETERMINATE ${counts.INDETERMINATE} · N/A ${counts['N/A']}</p>` +
    `<div class="filters" role="group" aria-label="Filter findings">` +
    `<span class="filter-field"><label for="filter-file">File</label> ` +
    `<select id="filter-file">${optionList(fileValues, 'All files')}</select></span> ` +
    `<span class="filter-field"><label for="filter-test">Test</label> ` +
    `<select id="filter-test">${optionList(testValues, 'All tests')}</select></span> ` +
    `<span class="filter-field"><label for="filter-rule">Rule</label> ` +
    `<select id="filter-rule">${optionList(ruleValues, 'All rules')}</select></span> ` +
    `<span class="filter-field"><label for="filter-outcome">Outcome</label> ` +
    `<select id="filter-outcome">${optionList(OUTCOME_ORDER, 'All outcomes')}</select></span> ` +
    `<button type="button" id="filter-clear">Clear all</button>` +
    `</div>` +
    `<p id="filter-status" aria-live="polite">Showing ${findings.length} of ${findings.length} findings</p>` +
    `<div id="filter-empty" class="empty-state" hidden>` +
    `<p>No findings match the current filters.</p>` +
    `<p>Active filters: <span id="filter-empty-filters"></span></p>` +
    `</div>` +
    `<div class="findings-list">${rows}</div>` +
    `</section>`
  );
}

function renderAnalysisSection(report: Json): string {
  const analysisStatus = text(report.analysisStatus);
  const evaluationStatus = text(report.evaluationStatus);
  const completeness = text(report.completeness);
  const alerts: string[] = [];
  if (completeness === 'INCOMPLETE') {
    alerts.push(
      '<p class="alert" role="status"><strong>[!] Analysis is INCOMPLETE — see limitations below before findings.</strong></p>',
    );
  } else if (completeness === 'NOT_APPLICABLE') {
    alerts.push(
      '<p class="alert" role="status"><strong>[!] Completeness is NOT_APPLICABLE — evidence completeness does not apply to this analysis; see limitations below.</strong></p>',
    );
  }
  if (analysisStatus === 'UNSUPPORTED') {
    alerts.push(
      '<p class="alert" role="status"><strong>[!] Analysis is UNSUPPORTED — see limitations below before findings.</strong></p>',
    );
  } else if (analysisStatus === 'FAILED') {
    alerts.push(
      '<p class="alert" role="status"><strong>[!] Analysis is FAILED — no analysis result was produced; see limitations below before findings.</strong></p>',
    );
  }
  if (evaluationStatus === 'FAILED') {
    alerts.push(
      '<p class="alert" role="status"><strong>evaluationStatus: FAILED — no rule verdict was produced. This is not a PASS or FAIL.</strong></p>',
    );
  }
  const reason =
    report.reasonCode !== undefined || report.reason !== undefined
      ? `<p class="reason"><strong>${esc(report.reasonCode)}</strong> — ${esc(report.reason)}</p>`
      : '';
  const runId = asRecord(report.run_identity).id;
  return (
    `<section id="section-analysis" aria-labelledby="heading-analysis">` +
    `<h2 id="heading-analysis">1. Analysis completed</h2>` +
    alerts.join('') +
    `<dl class="facts">` +
    `<dt>analysisStatus</dt><dd>${esc(analysisStatus)}</dd>` +
    `<dt>evaluationStatus</dt><dd>${esc(evaluationStatus)}</dd>` +
    `<dt>completeness</dt><dd>${esc(completeness)}</dd>` +
    `<dt>schemaVersion</dt><dd>${esc(report.schemaVersion)}</dd>` +
    `<dt>run identity</dt><dd>${esc(runId)}</dd>` +
    `</dl>${reason}` +
    `</section>`
  );
}

function renderScopeSection(report: Json, findings: readonly Json[]): string {
  const test = asRecord(report.test);
  const testType = asRecord(report.test_type);
  const config = asRecord(report.config);
  const configSummary = asRecord(config.summary);
  const repository = asRecord(report.repository);
  const ruleIds = uniqueSorted([
    ...asArray(report.rules)
      .map((raw) => asRecord(raw).rule)
      .filter((rule): rule is string => typeof rule === 'string'),
    ...findings.map((finding) => text(finding.rule_id, '')).filter((rule) => rule !== ''),
  ]);
  const ruleStatuses = new Map<string, string>();
  for (const finding of findings) {
    const ruleId = text(finding.rule_id, '');
    const status = text(finding.ruleStatus, '');
    if (ruleId !== '' && status !== '' && !ruleStatuses.has(ruleId)) ruleStatuses.set(ruleId, status);
  }
  const ruleItems = ruleIds.map(
    (ruleId) =>
      `<li><code>${escapeHtml(ruleId)}</code>` +
      `${ruleStatuses.has(ruleId) ? ` — status: ${escapeHtml(ruleStatuses.get(ruleId) as string)}` : ''}</li>`,
  );
  const testItems = asArray(report.testResults)
    .map((raw) => asRecord(asRecord(raw).test))
    .filter((entry) => typeof entry.name === 'string')
    .map((entry) => `<li>${esc(entry.name)}${entry.line !== undefined ? ` (line ${esc(entry.line)})` : ''}</li>`);
  const summaryJson = Object.keys(configSummary).length > 0 ? JSON.stringify(configSummary, null, 2) : '';
  const fileLocation = renderLocation(test.file, undefined);
  return (
    `<section id="section-scope" aria-labelledby="heading-scope">` +
    `<h2 id="heading-scope">2. Scope</h2>` +
    `<dl class="facts">` +
    `<dt>analyzed file</dt><dd>${fileLocation}</dd>` +
    `<dt>test type</dt><dd>${esc(testType.value)} (source: ${esc(testType.source)})</dd>` +
    `<dt>analysis construct</dt><dd>${esc(report.scope)}</dd>` +
    `<dt>adapter</dt><dd>${esc(report.adapter)} (decidedBy: ${esc(report.decidedBy)})</dd>` +
    `<dt>rules evaluated</dt><dd>${ruleItems.length > 0 ? `<ul>${ruleItems.join('')}</ul>` : 'none recorded'}</dd>` +
    `<dt>analyzed tests</dt><dd>${testItems.length > 0 ? `<ul>${testItems.join('')}</ul>` : 'no per-test declarations recorded'}</dd>` +
    `<dt>config fingerprint</dt><dd>${esc(config.fingerprint)}</dd>` +
    `<dt>repository</dt><dd>${esc(repository.id)} · revision ${esc(repository.revision)}</dd>` +
    `</dl>` +
    (summaryJson !== '' ? `<p>Non-secret config summary:</p><pre>${escapeHtml(summaryJson)}</pre>` : '') +
    `</section>`
  );
}

function renderLimitationsSection(report: Json, findings: readonly Json[], evidenceIndex: EvidenceIndex): string {
  const items: string[] = [];
  const analysisStatus = text(report.analysisStatus);
  const evaluationStatus = text(report.evaluationStatus);
  const completeness = text(report.completeness);
  if (analysisStatus !== 'SUCCESS') {
    items.push(`<li><strong>${esc(analysisStatus)}</strong> — analysis did not complete normally.</li>`);
  }
  if (evaluationStatus === 'FAILED') {
    items.push('<li><strong>evaluationStatus: FAILED</strong> — the engine produced no rule verdict.</li>');
  }
  if (completeness !== 'COMPLETE') {
    items.push(
      `<li><strong>${esc(completeness)}</strong> — evidence collection is not complete; findings may rest on partial evidence.</li>`,
    );
  }
  if (report.reasonCode !== undefined || report.reason !== undefined) {
    items.push(`<li><strong>${esc(report.reasonCode)}</strong> — ${esc(report.reason)}</li>`);
  }
  for (const [name, status] of Object.entries(asRecord(report.capabilities))) {
    items.push(`<li>capability <strong>${escapeHtml(name)}</strong>: ${esc(status)}</li>`);
  }
  for (const entry of evidenceIndex.byId.values()) {
    const record = entry.record;
    const coverage = asRecord(record.coverage);
    if (record.availability !== 'KNOWN' || coverage.status !== 'COMPLETE' || record.reason !== undefined) {
      items.push(
        `<li>evidence <strong>${esc(entry.type)}</strong>${entry.scopeKey !== 'file' ? ` (${esc(entry.scopeKey)})` : ''}: ` +
          `availability ${esc(record.availability)}; coverage ${esc(coverage.status)}` +
          `${record.reason !== undefined ? ` — ${esc(record.reason)}` : ''}</li>`,
      );
    }
  }
  for (const finding of findings) {
    const ruleId = text(finding.rule_id);
    for (const raw of asArray(asRecord(finding.evaluation).limitations)) {
      const limitation = asRecord(raw);
      items.push(
        `<li>rule <code>${escapeHtml(ruleId)}</code>: <strong>${esc(limitation.kind)}</strong>` +
          `${limitation.reason_code !== undefined ? ` (${esc(limitation.reason_code)})` : ''}` +
          `${limitation.detail !== undefined ? ` — ${esc(limitation.detail)}` : ''}</li>`,
      );
    }
  }
  return (
    `<section id="section-limitations" aria-labelledby="heading-limitations">` +
    `<h2 id="heading-limitations">3. Limitations</h2>` +
    `<p>All limitations are listed here before any finding.</p>` +
    (items.length > 0 ? `<ul>${items.join('')}</ul>` : `<p>No analysis limitations recorded.</p>`) +
    `</section>`
  );
}

function renderEvidenceSection(report: Json, evidenceIndex: EvidenceIndex): string {
  const fileEvidence = asRecord(report.evidence);
  const fileEntries: EvidenceEntry[] = [];
  for (const type of Object.keys(fileEvidence)) {
    const found = evidenceIndex.byScope.get('file')?.get(type);
    if (found !== undefined) fileEntries.push(found);
  }
  const list = fileEntries.length > 0 ? `<ul>${fileEntries.map(renderEvidenceItem).join('')}</ul>` : '';
  return (
    `<section id="section-evidence" aria-labelledby="heading-evidence">` +
    `<h2 id="heading-evidence">5. Evidence</h2>` +
    `<p>Per-finding evidence observed, evidence not available and provenance are shown in each finding's detail view (step 4). File-level evidence context:</p>` +
    (list !== '' ? list : `<p>No report-level evidence records.</p>`) +
    `</section>`
  );
}

const BASELINE_CATEGORY_ROWS: ReadonlyArray<[string, string, string]> = [
  ['new', 'new', 'current finding with no reliable baseline match — not called a regression'],
  ['resolved', 'resolved', 'baseline finding absent on a comparable rerun — the only category that may say resolved'],
  ['persistent', 'persistent', 'matched, materially equivalent outcome — shown as unchanged'],
  ['changed', 'changed', 'before → after with the change reason — never shown as resolved'],
  [
    'newly_indeterminate',
    'newly indeterminate',
    'its own category with the missing/insufficient evidence reason — never shown as resolved',
  ],
  ['newly_applicable', 'newly applicable', 'now applies — not a new failure'],
  ['no_longer_applicable', 'no longer applicable', 'no longer applies — not a resolution of a defect'],
  ['unmatched_ambiguous', 'unmatched/ambiguous', 'identity could not be matched confidently — never silently resolved'],
  ['not_comparable', 'not comparable', 'comparability gate failed — no delta counts'],
];

function renderBaselineSection(baseline: BaselineViewInput | undefined): string {
  const heading = '<h2 id="heading-baseline">6. Baseline changes</h2>';
  if (baseline === undefined) {
    return (
      `<section id="section-baseline" aria-labelledby="heading-baseline">` +
      heading +
      `<p>No baseline supplied — no comparison performed.</p>` +
      `</section>`
    );
  }
  const { result } = baseline;
  const revisions = `<p>baseline revision: ${esc(baseline.baselineRevision)} · current revision: ${esc(baseline.currentRevision)}</p>`;
  if (result.status === 'NOT_COMPARABLE') {
    const blocking = result.comparability.blockingReasons ?? [];
    const inputs = (result.comparability.inputs ?? []).filter((input) => input.state !== 'compatible');
    return (
      `<section id="section-baseline" aria-labelledby="heading-baseline">` +
      heading +
      revisions +
      `<p class="not-comparable"><strong>not comparable</strong> — the comparability gate failed; no delta was computed and no category counts are shown.</p>` +
      (blocking.length > 0 ? `<ul>${blocking.map((reason) => `<li>${esc(reason)}</li>`).join('')}</ul>` : '') +
      (inputs.length > 0
        ? `<ul>${inputs
            .map(
              (input) =>
                `<li>${esc(input.input)}: ${esc(input.state)} (${esc(input.code)}) — ${esc(input.reason)}</li>`,
            )
            .join('')}</ul>`
        : '') +
      `</section>`
    );
  }
  const rows = BASELINE_CATEGORY_ROWS.map(([key, label, meaning]) => {
    const count = result.counts?.[key as keyof typeof result.counts] ?? 0;
    return (
      `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(String(count))}</td>` +
      `<td>${escapeHtml(meaning)}</td></tr>`
    );
  }).join('');
  const groupedEntries = BASELINE_CATEGORY_ROWS.map(([key, label]) => {
    const entries = (result.entries ?? []).filter((entry) => entry.category === key);
    if (entries.length === 0) return '';
    const items = entries.map((entry) => {
      const before = entry.outcomeBefore !== undefined ? `${escapeHtml(entry.outcomeBefore)} → ` : '';
      const after = entry.outcomeAfter !== undefined ? escapeHtml(entry.outcomeAfter) : 'recorded';
      const rulePart = entry.ruleId !== undefined ? `<code>${escapeHtml(entry.ruleId)}</code> ` : '';
      const reasonCode = entry.reasonCode !== undefined ? ` (${escapeHtml(entry.reasonCode)})` : '';
      return `<li>${rulePart}${before}${after} — ${escapeHtml(entry.reason)}${reasonCode}</li>`;
    });
    return `<h3>${escapeHtml(label)}</h3><ul>${items.join('')}</ul>`;
  }).join('');
  const partial =
    result.status === 'PARTIAL' && (result.comparability.partialReasons ?? []).length > 0
      ? `<p>partial comparability: ${escapeHtml(result.comparability.partialReasons.join('; '))}</p>`
      : '';
  return (
    `<section id="section-baseline" aria-labelledby="heading-baseline">` +
    heading +
    revisions +
    `<p>Comparison status: ${esc(result.status)}</p>` +
    partial +
    `<table class="baseline-counts"><caption>Baseline comparison categories (recorded counts)</caption>` +
    `<thead><tr><th scope="col">Category</th><th scope="col">Count</th><th scope="col">Meaning</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    groupedEntries +
    `<p>Baseline changes are distinct from the findings list and never rewrite a finding's outcome.</p>` +
    `</section>`
  );
}

function renderPolicySection(policy: PolicyEvaluation | undefined): string {
  const heading = '<h2 id="heading-policy">7. Policy action</h2>';
  if (policy === undefined) {
    return (
      `<section id="section-policy" aria-labelledby="heading-policy">` +
      heading +
      `<p>Policy disposition not available — policy was not evaluated.</p>` +
      `</section>`
    );
  }
  const conditionItems = policy.conditions
    .map((condition) => {
      const exceptions = condition.appliedExceptions
        .map(
          (exception) =>
            `${escapeHtml(exception.rule)}${exception.condition !== undefined ? ` (${escapeHtml(exception.condition)})` : ''} → ${escapeHtml(exception.action.toUpperCase())}: ${escapeHtml(exception.reason)}`,
        )
        .join('; ');
      return (
        `<li><strong>${escapeHtml(condition.condition)}</strong>: ` +
        `<span class="policy-action">${escapeHtml(condition.action.toUpperCase())}</span> — ` +
        `matching items: ${escapeHtml(String(condition.count))}` +
        `${condition.rules.length > 0 ? `; rules: ${escapeHtml(condition.rules.join(', '))}` : ''}` +
        `; configured: ${escapeHtml(condition.configuredAction.toUpperCase())}` +
        `${exceptions !== '' ? `; exceptions applied: ${exceptions}` : ''}</li>`
      );
    })
    .join('');
  return (
    `<section id="section-policy" aria-labelledby="heading-policy">` +
    heading +
    `<p class="policy-disposition"><strong>Policy disposition — NOT a test outcome:</strong> ` +
    `<span class="badge policy-${slug(policy.disposition)}">${escapeHtml(policy.disposition)}</span></p>` +
    `<p class="policy-note">A policy disposition is not a test outcome: it does not mean a test failed; ` +
    `CLEAR does not mean rule verdicts passed; underlying outcomes unchanged.</p>` +
    (policy.conditions.length > 0 ? `<ul>${conditionItems}</ul>` : `<p>No policy conditions matched.</p>`) +
    (policy.incompleteAnalysis
      ? `<p>Incomplete analysis was disclosed to policy — incompleteness remains visible in steps 1 and 3.</p>`
      : '') +
    `</section>`
  );
}

const STYLES = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 1rem; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; line-height: 1.5; color: #1a1a1a; background: #ffffff; }
main { max-width: 72rem; margin: 0 auto; }
header, nav, footer { max-width: 72rem; margin: 0 auto 1rem; }
section { border: 1px solid #c9ced6; border-radius: 0.4rem; padding: 1rem; margin: 0 0 1rem; }
h1 { font-size: 1.5rem; }
h2 { font-size: 1.2rem; margin-top: 0; }
h3 { font-size: 1.05rem; }
a { color: #0b4f8a; }
a:focus-visible, button:focus-visible, select:focus-visible, summary:focus-visible { outline: 3px solid #0b4f8a; outline-offset: 2px; }
.skip-link { position: absolute; left: -9999px; top: 0; background: #ffffff; padding: 0.5rem; }
.skip-link:focus { position: static; display: inline-block; }
.alert { border-left: 4px solid #9a4b00; background: #fff4e5; padding: 0.5rem 0.75rem; }
.badge { display: inline-block; border: 1px solid currentColor; border-radius: 0.25rem; padding: 0 0.35rem; font-weight: 600; }
.reliability-marker, .location-unavailable, .location-not-linked { font-style: italic; }
.counts, .policy-note, .rule-authored-note, .limitations-note { font-size: 0.95rem; }
.filters { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: end; margin: 0.75rem 0; }
.filter-field { display: inline-flex; flex-direction: column; }
.finding { border-top: 1px solid #c9ced6; padding: 0.5rem 0; }
.finding details summary { cursor: pointer; }
.finding-fields { display: grid; grid-template-columns: minmax(10rem, 15rem) 1fr; gap: 0.25rem 0.75rem; }
.finding-fields dt { font-weight: 700; }
.finding-fields dd { margin: 0; overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; }
th, td { border: 1px solid #c9ced6; padding: 0.35rem 0.5rem; text-align: left; vertical-align: top; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 40rem) { .finding-fields { grid-template-columns: 1fr; } }
@media (prefers-color-scheme: dark) {
  body { color: #f2f2f2; background: #111111; }
  a { color: #8ecbff; }
  section, .finding, th, td { border-color: #4a4f57; }
  .alert { background: #33270f; border-left-color: #ffb65c; }
  .skip-link { background: #111111; }
  a:focus-visible, button:focus-visible, select:focus-visible, summary:focus-visible { outline-color: #8ecbff; }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
[hidden] { display: none !important; }
`;

/**
 * Static report-location script shipped with the generator (G1, spec §3;
 * D-20261218-5 Option A). The generation-time repo root is embedded as a
 * constant (same process.cwd() basis as repoRelativePath) and never appears in
 * visible markup. On load the shipped script compares the report file's actual
 * directory against it and degrades every source link (non-fragment anchors) to
 * text plus the visible, screen-reader-readable marker when they differ.
 */
function buildLocationScript(repoRoot: string): string {
  const rootLiteral = JSON.stringify(repoRoot)
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `
(function () {
  var REPO_ROOT = ${rootLiteral};
  function degrade() {
    var links = document.querySelectorAll('a[href]:not([href^="#"])');
    Array.prototype.forEach.call(links, function (link) {
      var parent = link.parentNode;
      var span = document.createElement('span');
      while (link.firstChild) span.appendChild(link.firstChild);
      var marker = document.createElement('span');
      marker.className = 'reliability-marker';
      marker.textContent = ' path unavailable from this report location';
      parent.insertBefore(span, link);
      parent.insertBefore(marker, link);
      parent.removeChild(link);
    });
  }
  var dir = null;
  try {
    var path = decodeURIComponent(window.location.pathname || '');
    var slash = path.lastIndexOf('/');
    if (slash >= 0) {
      dir = path.slice(0, slash) || '/';
      if (/^\\/[A-Za-z]:\\//.test(dir)) dir = dir.slice(1);
    }
  } catch (e) {
    dir = null;
  }
  var rootOk = REPO_ROOT !== '' && (REPO_ROOT.charAt(0) === '/' || /^[A-Za-z]:\\//.test(REPO_ROOT));
  if (!rootOk || dir !== REPO_ROOT) degrade();
})();
`;
}

function viewerRepoRoot(): string {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '';
  return cwd.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * Static filtering script shipped with the generator — never derived from
 * report data. Fragment format for shareable filter state (spec §4; reversible
 * implementation detail, D9):
 *   #filters?file=<enc>&test=<enc>&rule=<enc>&outcome=<enc>
 * Only non-empty axes are included, in fixed order. The fragment is untrusted
 * input: unknown keys/values are ignored (no filter), malformed pairs fail
 * safe, and values reach the DOM only via select.value of an existing option
 * and textContent — never parsed as HTML.
 */
const FILTER_SCRIPT = `
(function () {
  var axes = ['file', 'test', 'rule', 'outcome'];
  var selects = {};
  axes.forEach(function (axis) {
    selects[axis] = document.getElementById('filter-' + axis);
  });
  var rows = Array.prototype.slice.call(document.querySelectorAll('.finding'));
  var status = document.getElementById('filter-status');
  var empty = document.getElementById('filter-empty');
  var emptyFilters = document.getElementById('filter-empty-filters');
  var clear = document.getElementById('filter-clear');
  function readFragment() {
    var hash = window.location.hash || '';
    if (hash.charAt(0) === '#') hash = hash.slice(1);
    if (hash.indexOf('filters?') !== 0) return;
    hash.slice('filters?'.length).split('&').forEach(function (pair) {
      var eq = pair.indexOf('=');
      if (eq < 1) return;
      var key = pair.slice(0, eq);
      var value;
      try {
        key = decodeURIComponent(key);
        value = decodeURIComponent(pair.slice(eq + 1));
      } catch (e) {
        return;
      }
      if (axes.indexOf(key) === -1 || value === '') return;
      var select = selects[key];
      if (!select) return;
      var known = Array.prototype.some.call(select.options, function (option) {
        return option.value === value;
      });
      if (known) select.value = value;
    });
  }
  function syncFragment() {
    var parts = [];
    axes.forEach(function (axis) {
      var select = selects[axis];
      if (select && select.value !== '') parts.push(axis + '=' + encodeURIComponent(select.value));
    });
    var next = parts.length > 0 ? '#filters?' + parts.join('&') : '';
    if (window.location.hash !== next) window.location.hash = next;
  }
  function apply() {
    var active = [];
    var shown = 0;
    rows.forEach(function (row) {
      var match = axes.every(function (axis) {
        var select = selects[axis];
        var value = select ? select.value : '';
        return value === '' || row.getAttribute('data-' + axis) === value;
      });
      row.hidden = !match;
      if (match) shown += 1;
    });
    axes.forEach(function (axis) {
      var select = selects[axis];
      if (select && select.value !== '') active.push(axis + ': ' + select.value);
    });
    if (status) {
      status.textContent = 'Showing ' + shown + ' of ' + rows.length + ' findings' +
        (active.length > 0 ? ' (filters: ' + active.join(', ') + ')' : '');
    }
    if (empty) empty.hidden = shown !== 0 || rows.length === 0;
    if (emptyFilters) emptyFilters.textContent = active.join(', ');
  }
  axes.forEach(function (axis) {
    var select = selects[axis];
    if (select) select.addEventListener('change', function () {
      apply();
      syncFragment();
    });
  });
  if (clear) clear.addEventListener('click', function () {
    axes.forEach(function (axis) {
      var select = selects[axis];
      if (select) select.value = '';
    });
    apply();
    syncFragment();
  });
  readFragment();
  apply();
})();
`;

function renderErrorPage(message: string): string {
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>CheckTest report — could not be rendered</title>\n<style>${STYLES}</style>\n</head>\n<body>\n` +
    `<header><h1>CheckTest report</h1></header>\n<main><section id="section-error" aria-labelledby="heading-error">` +
    `<h2 id="heading-error">Report could not be rendered</h2><p>${escapeHtml(message)}</p></section></main>\n` +
    `<footer><p>Local, offline, sensitive artifact. CheckTest does not upload or store it.</p></footer>\n` +
    `</body>\n</html>`
  );
}

/** Render the offline HTML report (deterministic; no clock/timestamps). */
export function toHtml(input: ReportViewInput): string {
  const parsed = parseReportForView(input.report);
  if (!parsed.ok) return renderErrorPage(parsed.message);
  const report = parsed.report;
  const rulesById = ruleMetadataById(input.rules);
  const evidenceIndex = buildEvidenceIndex(report);
  const testById = testResultMap(report);
  const findings = asArray(report.ruleResults).filter((entry): entry is Json => isRecord(entry));
  const testFileRepo = repoRelativePath(asRecord(report.test).file);
  const runId = asRecord(report.run_identity).id;
  const title = runId !== undefined ? String(runId) : (testFileRepo?.path ?? 'report');
  const nav = [
    ['section-analysis', '1. Analysis completed'],
    ['section-scope', '2. Scope'],
    ['section-limitations', '3. Limitations'],
    ['section-findings', '4. Findings'],
    ['section-evidence', '5. Evidence'],
    ['section-baseline', '6. Baseline changes'],
    ['section-policy', '7. Policy action'],
  ]
    .map(([id, label]) => `<li><a href="#${id}">${label}</a></li>`)
    .join('');
  return (
    `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">\n` +
    `<title>CheckTest report — ${escapeHtml(title)}</title>\n<style>${STYLES}</style>\n</head>\n<body>\n` +
    `<a class="skip-link" href="#section-findings">Skip to findings</a>\n` +
    `<header><h1>CheckTest report — ${escapeHtml(title)}</h1>` +
    `<p class="artifact-note">Offline, local HTML report. No telemetry, no hosted account, no network requests.</p></header>\n` +
    `<nav aria-label="Report sections"><ul>${nav}</ul></nav>\n` +
    `<main>\n` +
    renderAnalysisSection(report) +
    renderScopeSection(report, findings) +
    renderLimitationsSection(report, findings, evidenceIndex) +
    renderFindingsSection(report, findings, rulesById, evidenceIndex, testById) +
    renderEvidenceSection(report, evidenceIndex) +
    renderBaselineSection(input.baseline) +
    renderPolicySection(input.policy) +
    `\n</main>\n` +
    `<footer>\n<p>Local, offline, sensitive artifact. This report may contain file paths, test names, or source excerpts. ` +
    `It is not uploaded by CheckTest; retention is controlled by the local filesystem or CI artifact store that receives it. ` +
    `Do not commit generated reports.</p>\n</footer>\n` +
    `<script>${buildLocationScript(viewerRepoRoot())}${FILTER_SCRIPT}</script>\n</body>\n</html>`
  );
}
