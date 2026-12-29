/**
 * Shared view-report helpers (WP-04 task 6, E-06): the view parsing, input
 * shape and repo-relative path validation shared by the HTML and Markdown
 * reporters, extracted so neither presentation reporter imports the other.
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

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
