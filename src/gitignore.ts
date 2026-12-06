/**
 * Shared `.gitignore` append mechanism (T1, D4).
 *
 * Extracted from the mutation-sandbox (`src/sandbox/init.ts`) so the sandbox and
 * the run-log writer (`src/runlog.ts`) share ONE idempotent append: it never
 * rewrites other lines, creates the file when absent, and matches an existing
 * entry by trimmed exact-line equality. Only the MECHANISM lives here; the
 * caller owns the POLICY — which line, and (sandbox F7) for which repo.
 */

import { existsSync, readFileSync, writeFileSync } from 'fs';

/** Outcome of an append attempt against a single `.gitignore`. */
export type GitignoreAppendAction = 'appended' | 'already-present';

/**
 * Append `requiredLine` to `gitignorePath`, idempotently.
 *
 * - A missing `.gitignore` is created.
 * - An existing entry (any line whose trimmed text equals `requiredLine`) is left
 *   untouched (`already-present`; the file is byte-identical).
 * - A file not terminated by a newline gets a separator before the appended block.
 * - `markerComment`, when supplied, is written on its own line immediately before
 *   the required line — and only on the append (never re-emitted once the line is
 *   present).
 */
export function appendGitignoreEntry(
  gitignorePath: string,
  requiredLine: string,
  markerComment?: string,
): GitignoreAppendAction {
  const existing = existsSync(gitignorePath) ? readFileSync(gitignorePath, 'utf8') : '';
  const lines = existing.split('\n');
  if (lines.some((line) => line.trim() === requiredLine)) {
    return 'already-present';
  }
  const separator = existing.length > 0 && !existing.endsWith('\n') ? '\n' : '';
  const block = markerComment === undefined ? requiredLine : `${markerComment}\n${requiredLine}`;
  writeFileSync(gitignorePath, `${existing}${separator}${block}\n`, 'utf8');
  return 'appended';
}
