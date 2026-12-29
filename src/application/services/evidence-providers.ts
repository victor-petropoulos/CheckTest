/**
 * Report-backed evidence application + TSX parse diagnostics (WP-02 task 6).
 *
 * Extracted from src/cli.ts. This module is FULLY GENERIC: it imports NO
 * concrete adapters (the adapter id the coverage provider applies to and the
 * evidence key the TSX parse warning reads are plain string parameters) — the
 * CLI dispatcher supplies the adapter-specific values (roadmap §7.2
 * generic-services rule; owner ruling OQ-4 BRANCH B, 2026-12-26).
 */

import { statSync } from 'fs';
import { execFileSync } from 'child_process';

import { applyCoverageReport } from '../../providers/coverage';
import { applyJestReport } from '../../providers/jest';
import { applyMutationReport } from '../../providers/mutation';
import { AnalysisOutput, AnalysisStatus } from '../../core/analysis';
import { UsageError } from '../../core/config';

/**
 * The CLI option surface read by applyEvidenceProviders. Structural subset of
 * src/cli.ts `Options` — declared here so the module does not import the
 * composition root.
 */
export interface EvidenceProviderOptions {
  coverageReport?: string;
  coverageMap?: string[];
  perTestRun?: boolean;
  perDeclarationCoverage?: boolean;
  sourceRevision?: string;
  mutationReport?: string;
  mutationSourceRevision?: string;
  jestReport?: string;
  jestSourceRevision?: string;
  config?: { sourceRevision?: string };
}

/**
 * T6 (owner ruling O2, 2026-11-22) — a `.tsx` file that fails to parse keeps its
 * report-level FAILED entry unchanged (no report-schema version / envelope change) and
 * additionally yields a one-line human-readable warning for the CLI's stderr
 * channel. Scoped to `.tsx` so the long-standing "FAILED is reported in JSON,
 * never stderr" contract for `.ts` (case-11) is untouched. Returns undefined for
 * every non-TSX / non-parse outcome, so no other report path changes.
 */
export function tsxParseWarning(
  filePath: string,
  analysis: AnalysisOutput,
  assertionEvidenceKey: string,
): string | undefined {
  if (!filePath.endsWith('.tsx')) return undefined;
  if (analysis.analysis.status !== AnalysisStatus.FAILED) return undefined;
  const reason = analysis.evidence[assertionEvidenceKey]?.reason;
  if (typeof reason !== 'string' || !reason.startsWith('parse diagnostics')) return undefined;
  return `checktest: TSX parse failure: ${filePath}: ${reason}`;
}

/**
 * S3 hardening: upper bound on a `--mutation-report` file, checked BEFORE the
 * file is read/parsed so an unbounded report cannot exhaust parse memory.
 * 10 MiB is ~36x the largest JSON artifact in this repo and ~20000x the largest
 * real Stryker fixture we ship; real-world Stryker reports are single-digit MB.
 */
export const MAX_MUTATION_REPORT_BYTES = 10 * 1024 * 1024;

/**
 * Refuse an EXISTING mutation report above MAX_MUTATION_REPORT_BYTES (S3) before
 * `applyMutationReport` reads it. A missing/unreadable file is left to the
 * provider's documented UNKNOWN-record path (exit 0); only an oversize existing
 * file is a usage error, mirroring the `unsupported --format` precedent
 * (docs/exit-codes.md row 1, "invalid value").
 */
function assertMutationReportSize(path: string): void {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    // Missing/unreadable: applyMutationReport emits its UNKNOWN record with the
    // read reason (mutation.ts:346). Not this guard's concern.
    return;
  }
  if (size > MAX_MUTATION_REPORT_BYTES) {
    throw new UsageError(
      `--mutation-report '${path}' is ${size} bytes; the limit is ${MAX_MUTATION_REPORT_BYTES} bytes (S3 guard against unbounded report parsing)`,
    );
  }
}

/**
 * Git HEAD for report freshness (WP1.3), falling back to 'unknown' outside a
 * repo. Extracted so the adapter collect call (collectAnalysisWithEvidence) and
 * the report-backed providers (applyEvidenceProviders) resolve the analyzed
 * revision identically.
 */
function detectAnalyzedRevision(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

/**
 * Apply report-backed evidence to the analysis envelope. Composition of the
 * collector output with the coverage/mutation providers belongs to the CLI
 * dispatcher; this helper only moves that existing block off runAnalysis's
 * complexity count. Return value is the rewritten envelope.
 */
export function applyEvidenceProviders(
  options: EvidenceProviderOptions,
  analysis: AnalysisOutput,
  adapterId: string,
  coverageEvidenceAdapterId: string,
): AnalysisOutput {
  // Git HEAD auto-detect for report freshness (WP1.3): when a report is
  // supplied, obtain the analyzed revision from git HEAD (falling back to
  // 'unknown' outside a repo) and pass it to the providers as analyzed_revision.
  let analyzedRevision: string | undefined;
  if (
    options.coverageReport !== undefined ||
    options.mutationReport !== undefined ||
    options.jestReport !== undefined
  ) {
    analyzedRevision = detectAnalyzedRevision();
  }
  if (options.coverageReport !== undefined || (options.coverageMap !== undefined && options.coverageMap.length > 0)) {
    // Coverage report path is required for a mapping to resolve; if only a map is
    // supplied without a report, there is nothing to map and we skip.
    if (options.coverageReport !== undefined) {
      // D-20261112-6: the core coverage provider (Istanbul/c8 lcov) applies ONLY
      // when the resolved adapter is the TypeScript adapter. Non-TS adapters own
      // their coverage evidence end-to-end (they consumed --coverage-report inside
      // collectAnalysis per D-20261112-5); applying the provider here would clobber
      // the adapter-supplied KNOWN record back to UNKNOWN.
      if (adapterId === coverageEvidenceAdapterId) {
        // Declared source revision precedence (design decision): CLI flag beats
        // config key; absent both, nothing is declared and the provider keeps
        // the revision-less INDETERMINATE path (keep_guard).
        const declaredRevision = options.sourceRevision ?? options.config?.sourceRevision;
        analysis = applyCoverageReport(analysis, options.coverageReport, {
          analyzedRevision,
          ...(declaredRevision !== undefined ? { source_revision: declaredRevision } : {}),
          coverageMap: options.coverageMap,
          per_test_run: options.perTestRun,
          per_declaration_coverage: options.perDeclarationCoverage,
        });
      }
    }
  }
  // Mutation evidence is file-level only. When --mutation-report points to a
  // parseable Stryker report, CT-MUT-001 (registered in the composed rule
  // registry) consumes the
  // mutation_score record and can flip the verdict (PASS ≥ 0.5, FAIL < 0.5);
  // missing / malformed / zero-valid / mismatched evidence stays INDETERMINATE.
  if (options.mutationReport !== undefined) {
    // S3: size cap enforced pre-parse (see assertMutationReportSize).
    assertMutationReportSize(options.mutationReport);
    analysis = applyMutationReport(analysis, options.mutationReport, {
      analyzedRevision,
      coverageMap: options.coverageMap,
      ...(options.mutationSourceRevision !== undefined
        ? { mutationSourceRevision: options.mutationSourceRevision }
        : {}),
    });
  }
  // Jest ingestion (ADR-049): advisory per-declaration flaky signal, present-only
  // and verdict-blind. Parse-only: a missing/malformed/unknown-shape report
  // degrades to UNKNOWN/INDETERMINATE, never a crash and never an exit-code move.
  if (options.jestReport !== undefined) {
    analysis = applyJestReport(analysis, options.jestReport, {
      analyzedRevision,
      ...(options.jestSourceRevision !== undefined ? { sourceRevision: options.jestSourceRevision } : {}),
    });
  }
  return analysis;
}
