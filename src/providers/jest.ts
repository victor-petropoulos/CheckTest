/**
 * External Jest `--json` report provider (ADR-049, wire 0.5 → 0.6).
 *
 * Parses a Jest `--json` report produced elsewhere (jest is NOT a CheckTest
 * dependency — the report is user-supplied) and attaches an OPTIONAL,
 * PRESENT-ONLY advisory `flaky_signal` record to the per-declaration
 * `testResults[].evidence` structure. It never runs Jest, never gates a
 * verdict and never changes an exit code (ADR-049 decision 1).
 *
 * Derivation is a stop-on-pass INFERENCE, documented as such (ADR-049 decision
 * 2, council guardrail 2): jest-circus re-runs a test only while it fails, so
 * `status === 'passed' && invocations > 1` ⇒ an earlier invocation failed — the
 * within-report disagreement. `retryReasons[]` is enrichment only and not read
 * here. Anything else (missing/unreadable/malformed report, unknown assertion
 * shape, duplicate titles, `it.each` 1:N rows, revision mismatch) degrades to
 * UNKNOWN/INDETERMINATE with a reason — never a crash, never a fabricated
 * signal, never a zero.
 *
 * Supported shape: jest 29.7.0 `--json` only (ADR-049 decision 7). Unknown
 * shape / other-major reports are validated BEFORE derivation and degrade to
 * INDETERMINATE.
 *
 * Core is language-agnostic: this module imports core types only.
 */
import { readFileSync } from 'fs';

import { normalizePath } from '../core/paths';
import { Availability, CollectionStatus, EvidenceRecord, Provenance, makeEvidenceRecord } from '../core/evidence';
import { AnalysisOutput, TestScopeResult } from '../core/analysis';
import { RuleResult } from '../core/result';

/** The advisory evidence key (ADR-049 decision 1; provisional name fixed at T5). */
export const JEST_FLAKY_SIGNAL = 'flaky_signal';

export interface JestReportOptions {
  provider?: string;
  provider_version?: string;
  providerVersion?: string;
  source_revision?: string;
  sourceRevision?: string;
  analyzedRevision?: string;
  analyzed_revision?: string;
  revision?: string;
}

/** One Jest assertionResult — only the fields the derivation reads. */
interface JestAssertionResult {
  title: string;
  status: unknown;
  invocations: unknown;
}

/** jest 29.7.0 `Status` union; anything else is an unsupported shape. */
const JEST_STATUSES = ['passed', 'failed', 'pending', 'todo', 'skipped', 'disabled'] as const;

function pick(opts: JestReportOptions | undefined, ...names: Array<keyof JestReportOptions>): string | undefined {
  if (opts === undefined) return undefined;
  for (const name of names) {
    const value = opts[name];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

/** Same wording as the coverage provider's freshness gate (src/providers/coverage.ts:159-163). */
function freshnessReason(revision: string, analyzed: string | undefined): string {
  return revision === 'unknown'
    ? 'report revision unknown; freshness cannot be established'
    : `source revision mismatch: report ${revision} != analyzed ${analyzed ?? ''}`.trim();
}

function flakyRecord(
  provider: string,
  version: string,
  revision: string,
  test: TestScopeTest,
  value: unknown,
  known: boolean,
  reason: string,
): EvidenceRecord {
  return makeEvidenceRecord({
    type: JEST_FLAKY_SIGNAL,
    value,
    availability: known ? Availability.KNOWN : Availability.UNKNOWN,
    provenance: Provenance.EXTERNAL,
    source: provider,
    collector_version: version,
    coverage: {
      status: known ? CollectionStatus.COMPLETE : CollectionStatus.UNAVAILABLE,
      supported_frameworks: ['jest'],
      supported_assertion_forms: [],
    },
    provider,
    provider_version: version,
    source_revision: revision,
    // TestIdentity carries no `file` field; the id is `<file>#<decl>@<line>:<i>`
    // (src/core/analysis.ts:84-95), so the file portion is read the same way the
    // reporter does (src/reporters/json.ts:356).
    location: { file: test.id.split('#', 1)[0], line: test.line },
    reason,
  });
}

type TestScopeTest = TestScopeResult['test'];

/** Title join is ambiguous: INDETERMINATE, never guessed (ADR-049 decision 3 + D8). */
function indeterminateRecord(
  provider: string,
  version: string,
  revision: string,
  test: TestScopeTest,
  reason: string,
): EvidenceRecord {
  return flakyRecord(provider, version, revision, test, RuleResult.INDETERMINATE, false, reason);
}

/**
 * Index a parsed report: normalized file key → assertion title → rows. Only
 * entries carrying a string title are indexable; the report file key is
 * `testFilePath` when present, else `name` (jest 29.7.0 OutputResults).
 */
function buildIndex(report: Record<string, unknown>): Map<string, Map<string, JestAssertionResult[]>> {
  const index = new Map<string, Map<string, JestAssertionResult[]>>();
  const testResults = report.testResults;
  if (!Array.isArray(testResults)) return index;
  for (const entry of testResults) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const result = entry as Record<string, unknown>;
    const fileKey = typeof result.testFilePath === 'string' ? result.testFilePath : result.name;
    if (typeof fileKey !== 'string') continue;
    const assertions = result.assertionResults;
    if (!Array.isArray(assertions)) continue;
    const byTitle = index.get(normalizePath(fileKey)) ?? new Map<string, JestAssertionResult[]>();
    for (const raw of assertions) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const assertion = raw as Record<string, unknown>;
      if (typeof assertion.title !== 'string') continue;
      const rows = byTitle.get(assertion.title) ?? [];
      rows.push({ title: assertion.title, status: assertion.status, invocations: assertion.invocations });
      byTitle.set(assertion.title, rows);
    }
    index.set(normalizePath(fileKey), byTitle);
  }
  return index;
}

/**
 * Resolve the report file key for the analyzed subject: exact normalized match
 * first, then an unambiguous basename match (mirrors applyCoverageReport's
 * exact-then-basename policy). `null` means absent; `'ambiguous'` means >1
 * basename candidates (the join cannot be established).
 */
function resolveFileIndex(
  index: Map<string, Map<string, JestAssertionResult[]>>,
  subjectFile: string,
): Map<string, JestAssertionResult[]> | 'ambiguous' | null {
  const target = normalizePath(subjectFile);
  const exact = index.get(target);
  if (exact !== undefined) return exact;
  const base = target.split('/').pop();
  const matches = Array.from(index.keys()).filter((key) => key.split('/').pop() === base);
  if (matches.length === 0) return null;
  if (matches.length > 1) return 'ambiguous';
  return index.get(matches[0])!;
}

function hasKnownStatus(status: unknown): boolean {
  return typeof status === 'string' && (JEST_STATUSES as readonly string[]).includes(status);
}

/** Classify one declaration against the indexed report; `undefined` = no advisory record. */
function classifyDeclaration(
  scope: TestScopeResult,
  byTitle: Map<string, JestAssertionResult[]>,
  duplicateDeclarations: Set<string>,
  provider: string,
  version: string,
  revision: string,
  mismatch: boolean,
  analyzed: string | undefined,
): EvidenceRecord | undefined {
  const test = scope.test;
  // ADR-049 D8: `it.each` rows expand to titles that do not identify the
  // declaration site — the (file, title) join is ambiguous, never guessed.
  if (test.declaration.endsWith('.each')) {
    return indeterminateRecord(
      provider,
      version,
      revision,
      test,
      'it.each rows do not carry the declaration title; the (file, title) join is ambiguous (ADR-049 D8)',
    );
  }
  if (duplicateDeclarations.has(test.name)) {
    return indeterminateRecord(
      provider,
      version,
      revision,
      test,
      'duplicate declaration titles in the file; the (file, title) join is ambiguous (ADR-049 decision 3)',
    );
  }
  const rows = byTitle.get(test.name);
  if (rows === undefined || rows.length === 0) return undefined;
  if (rows.length > 1) {
    return indeterminateRecord(
      provider,
      version,
      revision,
      test,
      'multiple assertionResults share the (file, title) join key; the join is ambiguous (ADR-049 decision 3)',
    );
  }
  const row = rows[0];
  // Field-shape validation BEFORE derivation (ADR-049 decision 7).
  if (!hasKnownStatus(row.status)) {
    return indeterminateRecord(
      provider,
      version,
      revision,
      test,
      `unsupported assertionResult status shape (ADR-049 decision 7; supported jest 29.7.0 --json only)`,
    );
  }
  if (
    (row.status === 'passed' || row.status === 'failed') &&
    !(typeof row.invocations === 'number' && Number.isInteger(row.invocations) && row.invocations >= 0)
  ) {
    return indeterminateRecord(
      provider,
      version,
      revision,
      test,
      'assertionResult carries no numeric invocations; the disagreement cannot be derived (ADR-049 decision 7)',
    );
  }
  // Only a passed test that ran more than once carries the stop-on-pass
  // inference; a hard fail is failing, not a disagreement, and a skipped /
  // pending test carries no invocation evidence.
  if (row.status !== 'passed' || (row.invocations as number) <= 1) return undefined;
  if (mismatch) {
    // Freshness gate (ADR-049 decision 2): no stale signal. Mirrors
    // applyCoverageReport's revision gate — UNKNOWN with a reason, no value.
    return flakyRecord(
      provider,
      version,
      revision,
      test,
      undefined,
      false,
      `${freshnessReason(revision, analyzed)} (no stale flaky signal)`,
    );
  }
  return flakyRecord(
    provider,
    version,
    revision,
    test,
    true,
    true,
    `within-report disagreement derived: status 'passed' after ${row.invocations} invocations — an earlier invocation failed (stop-on-pass; ADR-049 decision 2)`,
  );
}

/**
 * Attach advisory per-declaration flaky-signal records from an external Jest
 * `--json` report. Parse-only; a missing/unreadable/malformed report or an
 * unknown top-level shape leaves the envelope untouched (degrade-and-never-
 * crash, mirroring applyCoverageReport). Advisory-only: the analysis status and
 * every rule verdict are never touched (ADR-049 decision 1).
 */
export function applyJestReport(
  analysis: AnalysisOutput,
  reportPath: string,
  opts?: JestReportOptions,
): AnalysisOutput {
  const provider = pick(opts, 'provider') ?? 'jest';
  const version = pick(opts, 'provider_version', 'providerVersion') ?? '1.0.0';
  const revision = pick(opts, 'source_revision', 'sourceRevision', 'revision') ?? 'unknown';
  const analyzed = pick(opts, 'analyzedRevision', 'analyzed_revision');
  // Mirrors src/providers/coverage.ts:377 — an undefined declared revision
  // against a known analyzed revision cannot establish freshness either.
  const mismatch = analyzed !== undefined && (revision === 'unknown' || analyzed !== revision);

  let json: unknown;
  try {
    json = JSON.parse(readFileSync(reportPath, 'utf8'));
  } catch {
    // Missing, unreadable or malformed: no advisory record, no crash.
    return analysis;
  }
  if (json === null || typeof json !== 'object' || Array.isArray(json)) return analysis;
  const index = buildIndex(json as Record<string, unknown>);
  if (index.size === 0) return analysis;
  const byTitle = resolveFileIndex(index, analysis.subject.file);
  if (byTitle === null) return analysis;

  if (analysis.tests === undefined) return analysis;

  // Duplicate titles in ONE file make the (file, title) join ambiguous: every
  // declaration sharing that title is INDETERMINATE (ADR-049 decision 3).
  const titleCounts = new Map<string, number>();
  for (const scope of analysis.tests) {
    titleCounts.set(scope.test.name, (titleCounts.get(scope.test.name) ?? 0) + 1);
  }
  const duplicateDeclarations = new Set(
    Array.from(titleCounts.entries())
      .filter(([, count]) => count > 1)
      .map(([name]) => name),
  );

  const tests = analysis.tests.map((scope) => {
    if (byTitle === 'ambiguous') {
      const record = indeterminateRecord(
        provider,
        version,
        revision,
        scope.test,
        `ambiguous basename match for ${analysis.subject.file} in the Jest report (ADR-049 decision 3)`,
      );
      return { ...scope, evidence: { ...scope.evidence, [JEST_FLAKY_SIGNAL]: record } };
    }
    const record = classifyDeclaration(
      scope,
      byTitle,
      duplicateDeclarations,
      provider,
      version,
      revision,
      mismatch,
      analyzed,
    );
    // Present-only (ADR-049 decision 1): no record, no key.
    if (record === undefined) return scope;
    return { ...scope, evidence: { ...scope.evidence, [JEST_FLAKY_SIGNAL]: record } };
  });

  return { ...analysis, tests };
}
