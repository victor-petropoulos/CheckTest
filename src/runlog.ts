/**
 * Run-log directory owner (T2, plan D5).
 *
 * On every report-producing `check` run (the `runAnalysis` verdict path AND the
 * no-adapter exit-2 envelope), the CLI writes the full report JSON under
 * `.checktest/runs/` and appends one pointer line to `.checktest/index.jsonl`,
 * then appends `.checktest/` to the repo-root `.gitignore` (idempotent, via the
 * shared T1 helper). The log-dir REPRESENTATION — the filename scheme and the
 * index-line shape — is hidden inside this module: callers pass a report string
 * plus index INPUTS, never a path scheme.
 *
 * Failure semantics (plan guardrail): neither function here throws into the
 * caller. `writeRunLog` catches every I/O error and returns an optional warning
 * string the CLI prints on stderr; the run's exit code, verdict, stdout and
 * report schema are untouched. `readLogStatus` degrades to a not-present status
 * on any read error so `doctor` never fails on an unreadable log dir.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { randomBytes } from 'crypto';

import { appendGitignoreEntry } from './gitignore';

/** `.gitignore` entry the runner owns; the T1 helper owns the append mechanism. */
const GITIGNORE_LINE = '.checktest/';
/** Marker emitted once, immediately before the entry (plan Design 4). */
const GITIGNORE_MARKER = '# CheckTest run logs (per-run, gitignored)';

/** Reporter `summarize()` field names (src/reporters/json.ts), carried verbatim. */
export interface RunLogSummary {
  total: number;
  pass: number;
  fail: number;
  indeterminate: number;
  not_applicable: number;
  failed: number;
}

/**
 * Semantic fields a caller supplies for ONE index line. `writeRunLog` injects
 * the `ts` and the `reportPath` framing (it owns the filename), so a caller
 * never builds a path scheme.
 */
export interface RunLogIdentity {
  id: string;
  revPinned: boolean;
}

export interface RunLogIndexFields {
  test: string;
  rules: string[];
  exitCode: number;
  analysisStatus: string;
  evaluationStatus: string;
  completeness: string;
  adapter: string | null;
  /** Present only on the no-adapter path (e.g. `NO_ADAPTER_MATCHED`). */
  reasonCode?: string;
  summary: RunLogSummary;
  /**
   * Provenance contract §2.10 (C10): additive linkage to the report's run
   * identity, declared source revision, and configuration fingerprint.
   * Present-only — omitted when the report does not carry the value.
   */
  runIdentity?: RunLogIdentity;
  sourceRevision?: string;
  configFingerprint?: string;
}

/** Full index-line input for the pure builder: caller fields + writer framing. */
export interface RunLogIndexInput extends RunLogIndexFields {
  ts: string;
  reportPath: string;
}

/**
 * Optional run-log size/retention limits (§46 `--log-max` / `--log-retention`).
 * Both default to `undefined` = today's unlimited, no-rotation behavior, so a
 * three-argument `writeRunLog` call stays byte-identical to the pre-flag code.
 */
export interface RunLogLimits {
  /** Cap one run log's size in bytes; an oversized report is logged as a small JSON stub. */
  maxBytes?: number;
  /** Keep at most this many run logs; older run files and index lines are pruned. */
  retention?: number;
}

/** `.checktest` status for `doctor` (T8). */
export interface RunLogStatus {
  path: string;
  exists: boolean;
  runCount: number;
  lastRunAt: string | null;
}

/**
 * The effective log root: `CHECKTEST_LOG_DIR` (absolute) when set, else the
 * process cwd (the `check` invocation repo root; the mutation-sandbox default).
 */
export function resolveLogRoot(): string {
  const override = process.env.CHECKTEST_LOG_DIR;
  return resolve(override !== undefined && override !== '' ? override : process.cwd());
}

/**
 * Collision-safe run filename: `<UTC-compact>-<pid>-<rand6>.json`. Same-ms runs
 * differ by pid; same pid+ms differ by 6 random hex (`crypto.randomBytes(3)`).
 * `now` and `rand6` are injectable for deterministic tests; both default to the
 * real value, so zero-arg callers get the documented behavior.
 */
export function buildRunFileName(now: Date = new Date(), rand6: string = randomBytes(3).toString('hex')): string {
  const compact = now.toISOString().replace(/[-:.]/g, '');
  return `${compact}-${process.pid}-${rand6}.json`;
}

/**
 * Build the single-line JSON index entry. ONE shape for both write paths:
 * `reasonCode` is emitted only when set (the verdict path omits it).
 */
export function buildIndexLine(input: RunLogIndexInput): string {
  const line: Record<string, unknown> = {
    logSchemaVersion: 2,
    ts: input.ts,
    test: input.test,
    rules: input.rules,
    exitCode: input.exitCode,
    analysisStatus: input.analysisStatus,
    evaluationStatus: input.evaluationStatus,
    completeness: input.completeness,
    adapter: input.adapter,
  };
  if (input.reasonCode !== undefined) line.reasonCode = input.reasonCode;
  line.summary = input.summary;
  line.reportPath = input.reportPath;
  if (input.runIdentity !== undefined) {
    line.run_identity = { id: input.runIdentity.id, revPinned: input.runIdentity.revPinned };
  }
  if (input.sourceRevision !== undefined) line.source_revision = input.sourceRevision;
  if (input.configFingerprint !== undefined) line.config_fingerprint = input.configFingerprint;
  return JSON.stringify(line);
}

/**
 * Write one run log. Creates `.checktest/runs/` (recursive), writes the report
 * string byte-for-byte to `.checktest/runs/<name>.json`, appends one index line
 * to `.checktest/index.jsonl`, then appends `.checktest/` (with the marker) to
 * `<root>/.gitignore` via the shared helper.
 *
 * Never throws: returns `undefined` on success, or a `checktest: warning: ...`
 * string (for the caller to print on stderr) on any I/O failure. `indexLine` is
 * the caller's index INPUT fields; `ts` and `reportPath` are injected here.
 * `limits` (§46 flags) is applied after the write; an omitted `limits` object
 * reproduces the pre-flag unlimited behavior byte-for-byte.
 */
export function writeRunLog(
  root: string,
  reportJson: string,
  indexLine: RunLogIndexFields,
  limits: RunLogLimits = {},
): string | undefined {
  const checktestDir = join(root, '.checktest');
  try {
    const now = new Date();
    const name = buildRunFileName(now);
    mkdirSync(join(checktestDir, 'runs'), { recursive: true });
    const sizeBytes = Buffer.byteLength(reportJson, 'utf8');
    // `--log-max`: an oversized report is logged as a small valid-JSON stub so
    // every `runs/*.json` stays parseable and the cap holds. The report printed
    // on stdout and the index line are untouched.
    const body =
      limits.maxBytes !== undefined && sizeBytes > limits.maxBytes
        ? JSON.stringify({ logTruncated: true, maxBytes: limits.maxBytes, sizeBytes })
        : reportJson;
    writeFileSync(join(checktestDir, 'runs', name), body, 'utf8');
    const line = buildIndexLine({ ...indexLine, ts: now.toISOString(), reportPath: `.checktest/runs/${name}` });
    appendFileSync(join(checktestDir, 'index.jsonl'), `${line}\n`, 'utf8');
  } catch (error) {
    return `checktest: warning: could not write run log: ${(error as Error).message}`;
  }
  if (limits.retention !== undefined) {
    try {
      pruneRunLogs(checktestDir, limits.retention);
    } catch (error) {
      return `checktest: warning: could not prune run logs: ${(error as Error).message}`;
    }
  }
  try {
    appendGitignoreEntry(join(root, '.gitignore'), GITIGNORE_LINE, GITIGNORE_MARKER);
  } catch (error) {
    return `checktest: warning: could not update .gitignore: ${(error as Error).message}`;
  }
  return undefined;
}

/**
 * `--log-retention`: keep the newest `retention` index lines and delete the run
 * files they pointed at. `index.jsonl` line order IS write order, so pruning by
 * it is deterministic (filenames tie within one millisecond) and a surviving
 * pointer never outlives its report. Callers treat any throw as a warning
 * (best-effort invariant).
 */
function pruneRunLogs(checktestDir: string, retention: number): void {
  const indexPath = join(checktestDir, 'index.jsonl');
  if (!existsSync(indexPath)) return;
  const lines = readFileSync(indexPath, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0);
  if (lines.length <= retention) return;
  const pruned = lines.slice(0, lines.length - retention);
  // Rewrite the index FIRST: its line order is the write order (filenames are
  // not a total order within one millisecond), so this keeps pointer and file
  // pruning on the same, deterministic "oldest" definition.
  writeFileSync(indexPath, `${lines.slice(lines.length - retention).join('\n')}\n`, 'utf8');
  const runsDir = join(checktestDir, 'runs');
  for (const line of pruned) {
    let name: string | undefined;
    try {
      const parsed = JSON.parse(line) as { reportPath?: unknown };
      if (typeof parsed.reportPath === 'string') name = parsed.reportPath.split('/').pop();
    } catch {
      // A corrupt pointer line names no file; the index rewrite still applied.
    }
    if (name !== undefined && name !== '') {
      try {
        unlinkSync(join(runsDir, name));
      } catch {
        // Best-effort: an already-absent file is not an error.
      }
    }
  }
}

/**
 * Read the `.checktest` status for `doctor`. `runCount` is the number of
 * `index.jsonl` lines (0 when the index is absent); `lastRunAt` is the last
 * line's `ts` (or null). Any read error degrades to a not-present status.
 */
export function readLogStatus(root: string): RunLogStatus {
  const path = join(root, '.checktest');
  try {
    const exists = existsSync(path);
    const indexPath = join(path, 'index.jsonl');
    let runCount = 0;
    let lastRunAt: string | null = null;
    if (exists && existsSync(indexPath)) {
      const lines = readFileSync(indexPath, 'utf8')
        .split('\n')
        .filter((line) => line.trim().length > 0);
      runCount = lines.length;
      if (runCount > 0) {
        const parsed = JSON.parse(lines[runCount - 1]) as { ts?: unknown };
        lastRunAt = typeof parsed.ts === 'string' ? parsed.ts : null;
      }
    }
    return { path, exists, runCount, lastRunAt };
  } catch {
    return { path, exists: false, runCount: 0, lastRunAt: null };
  }
}
