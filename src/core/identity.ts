import { createHash } from 'crypto';
import { relative } from 'path';

/**
 * EA-3 run identity (decision record jev/record/checktest-p2-ea3-field-run-identity-2026-11-27.md).
 * Deterministic composite over the DECLARED inputs only: canonical JSON with
 * sorted scope file paths, sorted selected rule ids and the source revision
 * when supplied. No clock, no randomness.
 */
export function runIdentity(
  files: readonly string[],
  rules: readonly string[],
  sourceRevision: string | undefined,
): { id: string; revPinned: boolean } {
  // Machine-portable canonicalization: scope paths are relativized to cwd —
  // the same normalization the reporter applies to rendered paths
  // (`tests/fixtures/...` in goldens, not `/Users/...`), so the id reproduces
  // on CI where absolute checkout paths differ. Same invocation shape =>
  // same id on every machine; the id claims no path-portability beyond cwd.
  const canonical = JSON.stringify({
    files: [...new Set(files.map((f) => relative(process.cwd(), f)))].sort(),
    rules: [...new Set(rules)].sort(),
    ...(sourceRevision !== undefined ? { source_revision: sourceRevision } : {}),
  });
  return {
    id: `run:${createHash('sha256').update(canonical).digest('hex').slice(0, 16)}`,
    revPinned: sourceRevision !== undefined,
  };
}
