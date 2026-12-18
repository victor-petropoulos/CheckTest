/**
 * Comparison reporter (docs/baseline-contract.md §4–§6; roadmap §3.6, §6.7;
 * P3.5).
 *
 * Serialization ONLY: turns a P3.3 `ComparisonResult` into the JSON payload
 * and the human-readable summary. No comparison logic lives here — category
 * classification, counts, ordering and comparability come from `./compare.ts`
 * and `./comparability.ts`; this module only formats the one result so JSON
 * and human output cannot disagree.
 *
 * Deterministic: no clock, randomness, environment, or filesystem reads. No
 * proprietary format (roadmap §6.7): the JSON form is the existing baseline
 * envelope (`kind: 'baseline'`, `schemaVersion` from the JSON reporter) and
 * the human form is plain text following the roadmap §3.6 example shape
 * (counts + per-finding lists with before → after and reason).
 */

import { REPORT_SCHEMA_VERSION } from '../reporters/json';
import {
  COMPARISON_CATEGORIES,
  COMPARISON_CATEGORY_LABELS,
  type ComparisonCategory,
  type ComparisonCounts,
  type ComparisonEntry,
  type ComparisonResult,
} from './compare';
import type { ComparabilityState } from './comparability';
import type { Baseline } from './types';

export interface ComparisonReportInput {
  baselinePath: string;
  baseline: Baseline;
  current: Baseline;
  result: ComparisonResult;
}

export interface ComparisonReportPayload {
  kind: 'baseline';
  schemaVersion: string;
  operation: 'compare';
  status: ComparisonResult['status'];
  baselinePath: string;
  baseline: {
    baselineFormatVersion: Baseline['baselineFormatVersion'];
    checktestVersion: string;
    reportSchemaVersion: string;
    timestamp: string;
    completeness: Baseline['completeness'];
    findingCount: number;
  };
  current: {
    checktestVersion: string;
    reportSchemaVersion: string;
    completeness: Baseline['completeness'];
    findingCount: number;
  };
  counts: ComparisonCounts;
  entries: ComparisonEntry[];
  comparability: ComparisonResult['comparability'];
}

/** Human-readable summary labels matching the contract §4 / roadmap §3.4/§3.6 names. */
export const COMPARISON_COUNT_LABELS: Readonly<Record<ComparisonCategory, string>> = {
  new: 'New findings',
  resolved: 'Resolved findings',
  persistent: 'Persistent findings',
  changed: 'Changed findings',
  newly_indeterminate: 'Newly indeterminate',
  newly_applicable: 'Newly applicable',
  no_longer_applicable: 'No longer applicable',
  unmatched_ambiguous: 'Unmatched/ambiguous',
  not_comparable: 'Not comparable',
};

const COMPARABILITY_STATE_LABELS: Readonly<Record<ComparabilityState, string>> = {
  compatible: 'compatible',
  incompatible: 'incompatible',
  unknown: 'unknown',
};

/** The machine-readable comparison payload (`baseline compare --json`). */
export function buildComparisonReportPayload(input: ComparisonReportInput): ComparisonReportPayload {
  const { baselinePath, baseline, current, result } = input;
  return {
    kind: 'baseline',
    schemaVersion: REPORT_SCHEMA_VERSION,
    operation: 'compare',
    status: result.status,
    baselinePath,
    baseline: {
      baselineFormatVersion: baseline.baselineFormatVersion,
      checktestVersion: baseline.checktestVersion,
      reportSchemaVersion: baseline.schemaVersion,
      timestamp: baseline.timestamp,
      completeness: baseline.completeness,
      findingCount: baseline.findings.length,
    },
    current: {
      checktestVersion: current.checktestVersion,
      reportSchemaVersion: current.schemaVersion,
      completeness: current.completeness,
      findingCount: current.findings.length,
    },
    counts: result.counts,
    entries: result.entries,
    comparability: result.comparability,
  };
}

/** Serialized JSON comparison payload, deterministic for identical input (trailing LF). */
export function serializeComparisonReportJson(input: ComparisonReportInput): string {
  return `${JSON.stringify(buildComparisonReportPayload(input), null, 2)}\n`;
}

function comparisonContextLines(result: ComparisonResult): string[] {
  const { context } = result.comparability;
  const lines: string[] = [];
  if (context.baselineRevision !== undefined || context.currentRevision !== undefined) {
    lines.push(
      `Revision: baseline ${context.baselineRevision ?? '(none)'} -> current ${context.currentRevision ?? '(none)'}`,
    );
  }
  if (context.checktestVersionChanged) {
    lines.push(`CheckTest version: ${context.baselineChecktestVersion} -> ${context.currentChecktestVersion}`);
  }
  if (context.scopeAddedFiles.length > 0) {
    lines.push(`Scope added: ${context.scopeAddedFiles.join(', ')}`);
  }
  if (context.scopeRemovedFiles.length > 0) {
    lines.push(`Scope removed: ${context.scopeRemovedFiles.join(', ')}`);
  }
  if (context.configChanged) {
    lines.push('Configuration change: fingerprint differs');
    for (const change of context.configSummaryChanges) lines.push(`  ${change}`);
  }
  for (const change of context.ruleChanges.versionChanged) {
    lines.push(`Rule version change: ${change.ruleId} ${change.before} -> ${change.after}`);
  }
  for (const ruleId of context.ruleChanges.added) lines.push(`Rule added: ${ruleId}`);
  for (const ruleId of context.ruleChanges.removed) lines.push(`Rule removed: ${ruleId}`);
  for (const change of context.ruleChanges.statusChanged) {
    lines.push(`Rule status change: ${change.ruleId} ${change.before} -> ${change.after}`);
  }
  for (const change of context.adapterChanges) {
    lines.push(`Adapter change: ${change.adapterId} ${change.kind}`);
  }
  for (const change of context.capabilityChanges) {
    lines.push(`Capability change: ${change.capability} ${change.before} -> ${change.after}`);
  }
  return lines;
}

function comparabilityLines(result: ComparisonResult): string[] {
  const { inputs } = result.comparability;
  const counts: Record<ComparabilityState, number> = { compatible: 0, incompatible: 0, unknown: 0 };
  for (const entry of inputs) counts[entry.state] += 1;
  const summary =
    `${inputs.length} inputs (` +
    (Object.keys(COMPARABILITY_STATE_LABELS) as ComparabilityState[])
      .map((state) => `${counts[state]} ${COMPARABILITY_STATE_LABELS[state]}`)
      .join(', ') +
    ')';
  const lines = [`Comparability: ${summary}`];
  for (const entry of inputs) {
    if (entry.state === 'compatible') continue;
    lines.push(`  ${entry.input} [${entry.state}] ${entry.code}: ${entry.reason}`);
    for (const detail of entry.details) lines.push(`    ${detail}`);
  }
  return lines;
}

function comparisonFindingLines(result: ComparisonResult): string[] {
  const lines: string[] = [];
  for (const category of COMPARISON_CATEGORIES) {
    const entries = result.entries.filter((entry) => entry.category === category);
    if (entries.length === 0) continue;
    lines.push(`${COMPARISON_CATEGORY_LABELS[category]}:`);
    for (const entry of entries) {
      const subject = [entry.ruleId, entry.file].filter((part): part is string => part !== undefined).join(' ');
      lines.push(`  ${subject || entry.reasonCode}`);
      if (entry.outcomeBefore !== undefined || entry.outcomeAfter !== undefined) {
        if (entry.outcomeBefore !== entry.outcomeAfter) {
          lines.push(`  ${entry.outcomeBefore ?? '(none)'} -> ${entry.outcomeAfter ?? '(none)'}`);
        }
      }
      lines.push(`  Reason: ${entry.reason}`);
    }
  }
  return lines;
}

/** Human-readable comparison summary (`baseline compare` without `--json`). */
export function renderComparisonReport(input: ComparisonReportInput): string {
  const { baselinePath, baseline, current, result } = input;
  const lines = [
    'checktest baseline compare',
    '',
    `Baseline: ${baselinePath} (schema ${baseline.schemaVersion}, checktest ${baseline.checktestVersion})`,
    `Current:  checktest ${current.checktestVersion} (schema ${current.schemaVersion})`,
    '',
    `Comparison: ${result.status}`,
    ...comparabilityLines(result),
    '',
  ];
  const contextLines = comparisonContextLines(result);
  if (contextLines.length > 0) {
    lines.push(...contextLines, '');
  }
  for (const category of COMPARISON_CATEGORIES) {
    lines.push(`${COMPARISON_COUNT_LABELS[category]}:`.padEnd(26) + String(result.counts[category]));
  }
  const findingLines = comparisonFindingLines(result);
  if (findingLines.length > 0) lines.push('', ...findingLines);
  return `${lines.join('\n')}\n`;
}
