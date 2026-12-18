/**
 * External mutation evidence provider (P2.3, WP4.6 schema research).
 *
 * Parses a Stryker mutation-testing report (schema v1/v2) from disk into
 * normalized `mutation_score` `EvidenceRecord`s. It is PARSE-ONLY: it never
 * runs or rebuilds a mutation engine (roadmap constraint
 * docs/Development_Roadmap.md:1085) and never fabricates a score
 * (roadmap:1087, :1088).
 *
 * Missing / unreadable / malformed / unsupported reports degrade to explicit
 * UNKNOWN records with a reason — never a zero, never a crash.
 *
 * Evidence is FILE-LEVEL ONLY: a mutation report keys mutants by source file and
 * says nothing about individual test declarations, so no per-declaration record
 * is ever derived from it (roadmap:1086 "Do not assume file-level evidence is
 * test-level evidence").
 *
 * Metric definition (verified against Stryker docs via Context7):
 *   detected  = Killed + Timeout
 *   undetected= Survived + NoCoverage
 *   valid     = detected + undetected
 *   score     = detected / valid       (undefined when valid === 0)
 *   CompileError / RuntimeError / Ignored / Pending are NOT in the score.
 */
import { readFileSync } from 'fs';
import { normalizePath } from '../core/paths';

import {
  Availability,
  CollectionStatus,
  EVIDENCE_SCOPE_TEST_BODY,
  EvidenceStrength,
  EvidenceRecord,
  Provenance,
  makeEvidenceRecord,
} from '../core/evidence';
import { AnalysisOutput } from '../core/analysis';
import { toCoverageMappings } from './coverage';
import type { CoverageMapInput } from './coverage';

export interface MutationReportOptions {
  provider?: string;
  provider_version?: string;
  providerVersion?: string;
  source_revision?: string;
  sourceRevision?: string;
  /** Declared mutation report revision (--mutation-source-revision). */
  mutationSourceRevision?: string;
  mutation_source_revision?: string;
  analyzedRevision?: string;
  analyzed_revision?: string;
  revision?: string;
  /** Explicit from=to path mapping for the subject file (CLI --coverage-map). */
  coverageMap?: CoverageMapInput;
}

/** Per-file mutation score breakdown. `score` is null only when not computable. */
export interface MutationScore {
  score: number | null;
  detected: number;
  valid: number;
  killed: number;
  survived: number;
  timeout: number;
  noCoverage: number;
  compileError: number;
  runtimeError: number;
  ignored: number;
  pending: number;
}

/**
 * File-level sibling signals emitted next to `mutation_score` (Phase 4 Unit 1,
 * backlog #2; jev/record/ctmut001-payload-2026-11-30.md adopted
 * `sibling_evidence_records`). Both are derived from the SAME `mutants[]` array
 * that produced the score, so they can never describe a different report.
 */
export interface MutationSiblingSignals {
  /** Mutants Stryker reports as `NoCoverage`: no test exercises them. */
  uncovered_critical: number;
  /** Inclusive `[startLine, endLine]` ranges of COVERED mutants, sorted and merged. */
  coverage_range: Array<[number, number]>;
}

/** Per-file sibling derivation: same ok/failure union shape as `scoreMutants`. */
export type MutationSiblingResult = { ok: true; value: MutationSiblingSignals } | { ok: false; reason: string };

export interface MutationReportResult {
  records: Map<string, EvidenceRecord>;
  /**
   * Per-file sibling signals, keyed exactly like `records`. A file is absent
   * when its score record is UNKNOWN (no valid mutants, revision mismatch) or
   * when a covered mutant carries no usable location — the caller then emits
   * UNKNOWN sibling records, never a fabricated empty range.
   */
  siblingsFor: Map<string, MutationSiblingResult>;
  provider: string;
  provider_version: string;
  source_revision: string;
  reason?: string;
  mismatch?: boolean;
}

interface StatusCounts {
  killed: number;
  survived: number;
  timeout: number;
  noCoverage: number;
  compileError: number;
  runtimeError: number;
  ignored: number;
  pending: number;
}

function pick(
  opts: MutationReportOptions | undefined,
  ...names: Array<keyof MutationReportOptions>
): string | undefined {
  if (opts === undefined) return undefined;
  for (const name of names) {
    const value = opts[name];
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function coverageBlock(status: CollectionStatus): EvidenceRecord['coverage'] {
  return {
    status,
    supported_frameworks: [],
    supported_assertion_forms: [],
  };
}

/**
 * Turn one file's `mutants[]` into a score. Returns a failure reason instead of
 * a value whenever the report cannot be scored honestly — an unrecognized status
 * or zero valid mutants (never a fabricated zero).
 */
function scoreMutants(mutants: unknown[]): { ok: true; value: MutationScore } | { ok: false; reason: string } {
  const c: StatusCounts = {
    killed: 0,
    survived: 0,
    timeout: 0,
    noCoverage: 0,
    compileError: 0,
    runtimeError: 0,
    ignored: 0,
    pending: 0,
  };

  for (let i = 0; i < mutants.length; i += 1) {
    const mutant = mutants[i];
    if (mutant === null || typeof mutant !== 'object') {
      return { ok: false, reason: `mutant ${i} is not an object` };
    }
    const status = (mutant as Record<string, unknown>).status;
    // Explicit, exhaustive handling of the eight schema statuses. Anything else
    // leaves the file UNKNOWN rather than silently dropping a mutant.
    switch (status) {
      case 'Killed':
        c.killed += 1;
        break;
      case 'Survived':
        c.survived += 1;
        break;
      case 'Timeout':
        c.timeout += 1;
        break;
      case 'NoCoverage':
        c.noCoverage += 1;
        break;
      case 'CompileError':
        c.compileError += 1;
        break;
      case 'RuntimeError':
        c.runtimeError += 1;
        break;
      case 'Ignored':
        c.ignored += 1;
        break;
      case 'Pending':
        c.pending += 1;
        break;
      default:
        return { ok: false, reason: `unrecognized mutant status '${String(status)}' at mutant ${i}` };
    }
  }

  const detected = c.killed + c.timeout;
  const valid = detected + c.survived + c.noCoverage;
  if (valid === 0) {
    return {
      ok: false,
      reason: 'no valid mutants (ignored/pending/error only); mutation score not computable',
    };
  }

  return { ok: true, value: { score: detected / valid, detected, valid, ...c } };
}

/** A mutant's inclusive source-line range, or undefined when it has none usable. */
function mutantLineRange(mutant: unknown): [number, number] | undefined {
  const location = (mutant as Record<string, unknown>).location;
  if (location === null || typeof location !== 'object') return undefined;
  const { start, end } = location as { start?: { line?: unknown }; end?: { line?: unknown } };
  const startLine = start?.line;
  const endLine = end?.line ?? startLine;
  if (typeof startLine !== 'number' || !Number.isInteger(startLine)) return undefined;
  if (typeof endLine !== 'number' || !Number.isInteger(endLine) || endLine < startLine) return undefined;
  return [startLine, endLine];
}

/**
 * Derive `uncovered_critical` + `coverage_range` from the SAME mutants array the
 * score uses. NoCoverage mutants are the uncovered-critical count and contribute
 * no range; every other mutant is "covered" and contributes its location.
 * A covered mutant without a usable location fails the derivation (caller emits
 * UNKNOWN siblings) rather than silently shrinking the reported range.
 */
function siblingSignals(mutants: unknown[]): MutationSiblingResult {
  let uncovered = 0;
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < mutants.length; i += 1) {
    const status = (mutants[i] as Record<string, unknown> | null)?.status;
    if (status === 'NoCoverage') {
      uncovered += 1;
      continue;
    }
    const range = mutantLineRange(mutants[i]);
    if (range === undefined) {
      return { ok: false, reason: `mutant ${i} has no valid location; coverage_range not computable` };
    }
    ranges.push(range);
  }

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    // Overlapping OR adjacent ranges describe one continuous span (line N+1
    // directly follows line N), so both merge.
    if (last !== undefined && start <= last[1] + 1) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return { ok: true, value: { uncovered_critical: uncovered, coverage_range: merged } };
}

function isUnavailableRevision(revision: string, analyzed: string | undefined): boolean {
  return analyzed !== undefined && (revision === 'unknown' || analyzed !== revision);
}
function reasonRevision(revision: string, analyzed: string | undefined): string {
  return revision === 'unknown'
    ? 'mutation report revision unknown; freshness cannot be established'
    : `mutation report revision ${revision} does not match analyzed revision ${analyzed ?? ''}`.trim();
}
function buildRecord(
  provider: string,
  version: string,
  revision: string,
  value: MutationScore | undefined,
  mismatch: boolean,
  analyzed: string | undefined,
  failureReason: string | undefined,
): EvidenceRecord {
  const unavailable = mismatch || isUnavailableRevision(revision, analyzed);
  if (unavailable) {
    return makeEvidenceRecord({
      type: 'mutation_score',
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.EXTERNAL,
      source: provider,
      collector_version: version,
      scope: EVIDENCE_SCOPE_TEST_BODY,
      coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: reasonRevision(revision, analyzed),
      evidenceStrength: EvidenceStrength.UNSUPPORTED,
    });
  }
  if (value === undefined) {
    return makeEvidenceRecord({
      type: 'mutation_score',
      value: undefined,
      availability: Availability.UNKNOWN,
      provenance: Provenance.EXTERNAL,
      source: provider,
      collector_version: version,
      scope: EVIDENCE_SCOPE_TEST_BODY,
      coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: failureReason,
      evidenceStrength: EvidenceStrength.UNSUPPORTED,
    });
  }
  return makeEvidenceRecord({
    type: 'mutation_score',
    value,
    availability: Availability.KNOWN,
    provenance: Provenance.EXTERNAL,
    source: provider,
    collector_version: version,
    scope: EVIDENCE_SCOPE_TEST_BODY,
    coverage: coverageBlock(CollectionStatus.COMPLETE),
    provider,
    provider_version: version,
    source_revision: revision,
  });
}

function parseFiles(
  files: Record<string, unknown>,
  provider: string,
  version: string,
  revision: string,
  mismatch: boolean,
  analyzed: string | undefined,
): { records: Map<string, EvidenceRecord>; siblingsFor: Map<string, MutationSiblingResult> } {
  const records = new Map<string, EvidenceRecord>();
  const siblingsFor = new Map<string, MutationSiblingResult>();
  for (const [file, info] of Object.entries(files)) {
    const recInfo = (info ?? {}) as Record<string, unknown>;
    // Fail closed (P5.5): `mutants` is a required array field of a file entry;
    // missing/non-array is malformed, never quietly treated as zero mutants.
    if (!Array.isArray(recInfo.mutants)) {
      records.set(
        file,
        buildRecord(
          provider,
          version,
          revision,
          undefined,
          mismatch,
          analyzed,
          'malformed mutation report: file entry missing or invalid mutants array',
        ),
      );
      continue;
    }
    const mutants = recInfo.mutants as unknown[];
    const scored = scoreMutants(mutants);
    const record = scored.ok
      ? buildRecord(provider, version, revision, scored.value, mismatch, analyzed, undefined)
      : buildRecord(provider, version, revision, undefined, mismatch, analyzed, scored.reason);
    records.set(file, record);
    // Siblings describe only a KNOWN score: an unavailable (mismatched revision)
    // or uncomputable file has no honest sibling claim to make.
    if (scored.ok && record.availability === Availability.KNOWN) {
      siblingsFor.set(file, siblingSignals(mutants));
    }
  }
  return { records, siblingsFor };
}

export function parseMutationReport(path: string, opts?: MutationReportOptions): MutationReportResult {
  const providerOverride = pick(opts, 'provider');
  const version = pick(opts, 'provider_version', 'providerVersion') ?? '1.0.0';
  const revision =
    pick(opts, 'mutationSourceRevision', 'mutation_source_revision', 'source_revision', 'sourceRevision', 'revision') ??
    'unknown';
  const analyzed = pick(opts, 'analyzedRevision', 'analyzed_revision');
  const mismatch = analyzed !== undefined && (revision === 'unknown' || analyzed !== revision);
  const provider = providerOverride ?? 'stryker';

  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    return {
      records: new Map(),
      siblingsFor: new Map(),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: `unable to read mutation report: ${(error as Error).message}`,
    };
  }

  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return {
      records: new Map(),
      siblingsFor: new Map(),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: `malformed mutation report JSON: ${(error as Error).message}`,
    };
  }

  if (json === null || typeof json !== 'object' || Array.isArray(json)) {
    return {
      records: new Map(),
      siblingsFor: new Map(),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: 'malformed mutation report: root is not an object',
      mismatch: mismatch || undefined,
    };
  }

  const obj = json as Record<string, unknown>;

  // schemaVersion is required by the Stryker schema; explicitly support the
  // tested forms only: v1/v2 with .0-padded sub-versions ("1", "1.0", "1.0.0",
  // "2", "2.0", "2.0.0"). Untested minor versions (e.g. "2.1") are unsupported —
  // no superficial version acceptance.
  const schema = obj.schemaVersion;
  if (typeof schema !== 'string' || !/^[12](\.0)*$/.test(schema)) {
    return {
      records: new Map(),
      siblingsFor: new Map(),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: `unsupported mutation report schema version: ${String(schema)}`,
      mismatch: mismatch || undefined,
    };
  }

  if (obj.files === undefined || typeof obj.files !== 'object' || obj.files === null || Array.isArray(obj.files)) {
    return {
      records: new Map(),
      siblingsFor: new Map(),
      provider,
      provider_version: version,
      source_revision: revision,
      reason: 'malformed mutation report: missing or invalid files object',
      mismatch: mismatch || undefined,
    };
  }

  const { records, siblingsFor } = parseFiles(
    obj.files as Record<string, unknown>,
    provider,
    version,
    revision,
    mismatch,
    analyzed,
  );
  const result: MutationReportResult = {
    records,
    siblingsFor,
    provider,
    provider_version: version,
    source_revision: revision,
  };
  if (records.size === 0) result.reason = 'mutation report contained no file entries';
  if (mismatch) result.mismatch = true;
  return result;
}

/** The matching key/record pair — sibling signals are keyed by the same file key. */
export function findFileEntry(
  parsed: MutationReportResult,
  filePath: string,
): { key: string; record: EvidenceRecord } | undefined {
  const target = normalizePath(filePath);
  for (const [key, record] of parsed.records) {
    if (normalizePath(key) === target) return { key, record };
  }
  return undefined;
}

function unknownRecord(parsed: MutationReportResult, reason: string): EvidenceRecord {
  return makeEvidenceRecord({
    type: 'mutation_score',
    value: undefined,
    availability: Availability.UNKNOWN,
    provenance: Provenance.EXTERNAL,
    source: parsed.provider,
    collector_version: parsed.provider_version,
    scope: EVIDENCE_SCOPE_TEST_BODY,
    coverage: coverageBlock(CollectionStatus.UNAVAILABLE),
    provider: parsed.provider,
    provider_version: parsed.provider_version,
    source_revision: parsed.source_revision,
    reason,
    evidenceStrength: EvidenceStrength.UNSUPPORTED,
  });
}

/**
 * One sibling record. Availability and coverage mirror the resolved
 * `mutation_score` record's state, so a consumer can never see a KNOWN sibling
 * next to an UNKNOWN score for the same file/revision.
 */
export function buildSiblingRecord(
  parsed: MutationReportResult,
  type: 'uncovered_critical' | 'coverage_range',
  availability: Availability,
  value: unknown,
  reason: string | undefined,
): EvidenceRecord {
  const known = availability === Availability.KNOWN;
  return makeEvidenceRecord({
    type,
    value,
    availability,
    provenance: Provenance.EXTERNAL,
    source: parsed.provider,
    collector_version: parsed.provider_version,
    scope: EVIDENCE_SCOPE_TEST_BODY,
    coverage: coverageBlock(known ? CollectionStatus.COMPLETE : CollectionStatus.UNAVAILABLE),
    provider: parsed.provider,
    provider_version: parsed.provider_version,
    source_revision: parsed.source_revision,
    reason,
    evidenceStrength: known ? undefined : EvidenceStrength.UNSUPPORTED,
  });
}

/**
 * Sibling records for the file whose `mutation_score` record was resolved.
 * KNOWN only when that record is KNOWN AND the per-file signals derived; every
 * unknown path reuses the score record's own reason (mapping note included), so
 * siblings never invent a reason or an empty `[]` range.
 */
export function siblingRecords(
  parsed: MutationReportResult,
  key: string | undefined,
  scoreRecord: EvidenceRecord,
): { uncovered_critical: EvidenceRecord; coverage_range: EvidenceRecord } {
  const signals = key === undefined ? undefined : parsed.siblingsFor.get(key);
  if (scoreRecord.availability === Availability.KNOWN && signals !== undefined && signals.ok) {
    return {
      uncovered_critical: buildSiblingRecord(
        parsed,
        'uncovered_critical',
        Availability.KNOWN,
        signals.value.uncovered_critical,
        scoreRecord.reason,
      ),
      coverage_range: buildSiblingRecord(
        parsed,
        'coverage_range',
        Availability.KNOWN,
        signals.value.coverage_range,
        scoreRecord.reason,
      ),
    };
  }
  const reason =
    (signals !== undefined && !signals.ok ? signals.reason : undefined) ??
    scoreRecord.reason ??
    'mutation sibling signals not computable';
  return {
    uncovered_critical: buildSiblingRecord(parsed, 'uncovered_critical', Availability.UNKNOWN, undefined, reason),
    coverage_range: buildSiblingRecord(parsed, 'coverage_range', Availability.UNKNOWN, undefined, reason),
  };
}

/**
 * Attach a file-level `mutation_score` record to `AnalysisOutput.evidence`,
 * together with its SIBLING records `uncovered_critical` and `coverage_range`
 * (Phase 4 Unit 1, backlog #2) built from the same per-file mutants.
 * Mutation evidence never reaches a per-declaration scope (roadmap:1086), so no
 * `TestScopeResult` is touched. CT-MUT-001 (active since SP3.2, ct-mut-001.ts:48)
 * consumes this record and flips the verdict when a parseable Stryker report is
 * supplied; missing/malformed/zero-valid evidence remains INDETERMINATE.
 */
export function applyMutationReport(
  analysis: AnalysisOutput,
  reportPath: string,
  opts?: MutationReportOptions,
): AnalysisOutput {
  const parsed = parseMutationReport(reportPath, opts);
  // Coverage-map-style redirect (CLI --coverage-map): mirrors applyCoverageReport
  // (coverage.ts:513-519) — exact-match only, no basename fallbacks.
  const mappedEntry = toCoverageMappings(opts?.coverageMap).find(
    (m) => normalizePath(m.from) === normalizePath(analysis.subject.file),
  );
  const mappedTo = mappedEntry?.to;
  const mappingReason =
    mappedTo !== undefined ? `mutation mapped from ${mappedEntry!.from} to ${mappedTo} per user mapping` : undefined;

  let record: EvidenceRecord;
  let siblingKey: string | undefined;
  if (mappedTo !== undefined) {
    const target = findFileEntry(parsed, mappedTo);
    siblingKey = target?.key;
    record =
      target !== undefined
        ? {
            ...target.record,
            reason: target.record.reason ? `${mappingReason} (${target.record.reason})` : mappingReason,
          }
        : unknownRecord(parsed, `${mappingReason} (no mutation data for ${mappedTo})`);
  } else {
    // Whole-report failure (missing/malformed/unsupported) keeps its parse reason;
    // a parsed report that simply lacks this file gets a per-file reason.
    const target = findFileEntry(parsed, analysis.subject.file);
    siblingKey = target?.key;
    record =
      target?.record ??
      unknownRecord(
        parsed,
        parsed.records.size === 0 && parsed.reason !== undefined
          ? parsed.reason
          : `no mutation data for ${analysis.subject.file}`,
      );
  }

  return {
    ...analysis,
    evidence: { ...analysis.evidence, mutation_score: record, ...siblingRecords(parsed, siblingKey, record) },
  };
}
