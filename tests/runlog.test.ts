/**
 * Unit tests for `src/runlog.ts` (T2 — the `.checktest/` log-dir OWNER, plan D5).
 *
 * The module hides the log-dir representation (filename scheme, index shape);
 * callers pass a report string + index inputs, never a path scheme. Both write
 * paths (verdict runAnalysis report, no-adapter envelope) share ONE index-line
 * shape and ONE `writeRunLog` call.
 *
 * Acceptance cases (plan T2):
 *   (a) `buildRunFileName` unique across N calls in the same millisecond (pid
 *       fixed → rand differs) and matches the scheme regex
 *   (b) `buildIndexLine` carries every field with the right types, single-line
 *   (c) `writeRunLog` writes runs/<name>.json byte-identical to the passed report
 *       string + appends exactly one parseable index line
 *   (d) an unwritable root returns a warning and throws nothing
 *   (e) `resolveLogRoot` honors CHECKTEST_LOG_DIR, defaults under cwd
 *   (f) `readLogStatus` counts lines / missing index → 0 / lastRunAt
 *   (g) `.checktest/` appended once via the T1 helper with the plan marker;
 *       second write is a no-op
 *
 * Uses tmp dirs only — never the repo `.gitignore` or `.checktest`.
 */

import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';

import { buildIndexLine, buildRunFileName, readLogStatus, resolveLogRoot, writeRunLog } from '../src/runlog';
import type { RunLogIndexFields } from '../src/runlog';

const TMP_ROOT = tmpdir();
const dirs: string[] = [];

function tmpDir(): string {
  const dir = mkdtempSync(join(TMP_ROOT, 'ct-runlog-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const verdictFields: RunLogIndexFields = {
  test: 'src/example.test.ts',
  rules: ['CT-INT-001'],
  exitCode: 0,
  analysisStatus: 'SUCCESS',
  evaluationStatus: 'EVALUATED',
  completeness: 'COMPLETE',
  adapter: 'typescript',
  summary: { total: 1, pass: 1, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
};

const noAdapterFields: RunLogIndexFields = {
  test: 'src/example.xyz',
  rules: ['CT-INT-001'],
  exitCode: 2,
  analysisStatus: 'UNSUPPORTED',
  evaluationStatus: 'FAILED',
  completeness: 'NOT_APPLICABLE',
  adapter: null,
  reasonCode: 'NO_ADAPTER_MATCHED',
  summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
};

const NAME_RE = /^\d{8}T\d{9}Z-\d+-[0-9a-f]{6}\.json$/;
const GITIGNORE_MARKER = '# CheckTest run logs (per-run, gitignored)';

// (a)
describe('buildRunFileName — scheme + collision safety', () => {
  it('matches the <UTCcompact>-<pid>-<rand6>.json scheme', () => {
    expect(buildRunFileName()).toMatch(NAME_RE);
  });

  it('composes a unique key from <ms>-<pid>-<rand6>: 500 same-ms calls are distinct', () => {
    const now = new Date('2026-12-05T14:30:12.345Z');
    // Deterministic rand6: fixed ms + pid, only the random field varies → proves
    // the name is injective in its key components (no fixed-ms collisions).
    const names = Array.from({ length: 500 }, (_, i) => buildRunFileName(now, i.toString(16).padStart(6, '0')));
    expect(new Set(names).size).toBe(500);
    expect(names[0]).toBe(`20261205T143012345Z-${process.pid}-000000.json`);
    expect(names[499]).toBe(`20261205T143012345Z-${process.pid}-0001f3.json`);
    // A different millisecond with the SAME rand6 still yields a distinct name.
    expect(buildRunFileName(now, 'aaaaaa')).not.toBe(buildRunFileName(new Date('2026-12-05T14:30:12.346Z'), 'aaaaaa'));
    // Real entropy: two zero-arg calls differ (rand6 collides with p ≈ 2^-24).
    expect(buildRunFileName()).not.toBe(buildRunFileName());
  });
});

// (b) + (c) index-line shape: ONE shape covers both paths
describe('buildIndexLine — one shape, both write paths', () => {
  it('verdict input carries every field with the right types and omits reasonCode', () => {
    const line = buildIndexLine({
      ...verdictFields,
      ts: '2026-12-05T14:30:12.345Z',
      reportPath: '.checktest/runs/x.json',
    });
    expect(line).not.toContain('\n');
    const parsed = JSON.parse(line);
    expect(parsed).toEqual({
      logSchemaVersion: 2,
      ts: '2026-12-05T14:30:12.345Z',
      test: 'src/example.test.ts',
      rules: ['CT-INT-001'],
      exitCode: 0,
      analysisStatus: 'SUCCESS',
      evaluationStatus: 'EVALUATED',
      completeness: 'COMPLETE',
      adapter: 'typescript',
      summary: { total: 1, pass: 1, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
      reportPath: '.checktest/runs/x.json',
    });
    expect('reasonCode' in parsed).toBe(false);
    expect(typeof parsed.exitCode).toBe('number');
    expect(Array.isArray(parsed.rules)).toBe(true);
  });

  it('no-adapter input carries adapter null, reasonCode, statuses, exit 2, zeroed summary', () => {
    const line = buildIndexLine({
      ...noAdapterFields,
      ts: '2026-12-05T14:30:12.345Z',
      reportPath: '.checktest/runs/y.json',
    });
    const parsed = JSON.parse(line);
    expect(parsed.adapter).toBeNull();
    expect(parsed.reasonCode).toBe('NO_ADAPTER_MATCHED');
    expect(parsed.analysisStatus).toBe('UNSUPPORTED');
    expect(parsed.evaluationStatus).toBe('FAILED');
    expect(parsed.completeness).toBe('NOT_APPLICABLE');
    expect(parsed.exitCode).toBe(2);
    expect(parsed.summary).toEqual({ total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 });
  });

  it('v2 linkage: run_identity, source_revision, config_fingerprint are additive and present-only', () => {
    const withLinkage = JSON.parse(
      buildIndexLine({
        ...verdictFields,
        ts: '2026-12-05T14:30:12.345Z',
        reportPath: '.checktest/runs/x.json',
        runIdentity: { id: 'run:0123456789abcdef', revPinned: true },
        sourceRevision: 'abc123',
        configFingerprint: 'sha256:' + 'a'.repeat(64),
      }),
    );
    expect(withLinkage.logSchemaVersion).toBe(2);
    expect(withLinkage.run_identity).toEqual({ id: 'run:0123456789abcdef', revPinned: true });
    expect(withLinkage.source_revision).toBe('abc123');
    expect(withLinkage.config_fingerprint).toBe('sha256:' + 'a'.repeat(64));

    // Absent inputs omit the fields entirely (present-only, never null/empty).
    const withoutLinkage = JSON.parse(
      buildIndexLine({
        ...verdictFields,
        ts: '2026-12-05T14:30:12.345Z',
        reportPath: '.checktest/runs/x.json',
      }),
    );
    expect('run_identity' in withoutLinkage).toBe(false);
    expect('source_revision' in withoutLinkage).toBe(false);
    expect('config_fingerprint' in withoutLinkage).toBe(false);
  });
});

// (c)
describe('writeRunLog — artifacts + index line', () => {
  it('writes runs/<name>.json byte-identical and appends one parseable index line', () => {
    const root = tmpDir();
    const reportJson = JSON.stringify({ hello: 'world' }, null, 2);

    const warning = writeRunLog(root, reportJson, verdictFields);

    expect(warning).toBeUndefined();
    const runsDir = join(root, '.checktest', 'runs');
    const files = readdirSync(runsDir);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(NAME_RE);
    expect(readFileSync(join(runsDir, files[0]), 'utf8')).toBe(reportJson);

    const indexLines = readFileSync(join(root, '.checktest', 'index.jsonl'), 'utf8')
      .trimEnd()
      .split('\n');
    expect(indexLines).toHaveLength(1);
    const parsed = JSON.parse(indexLines[0]);
    expect(parsed.logSchemaVersion).toBe(2);
    expect(parsed.test).toBe('src/example.test.ts');
    expect(parsed.rules).toEqual(['CT-INT-001']);
    expect(parsed.exitCode).toBe(0);
    expect(parsed.summary).toEqual(verdictFields.summary);
    expect(parsed.reportPath).toBe(`.checktest/runs/${files[0]}`);
    expect(typeof parsed.ts).toBe('string');
  });

  it('appends exactly one well-formed line per write (N sequential writes)', () => {
    const root = tmpDir();
    for (let i = 0; i < 3; i += 1) writeRunLog(root, '{}', verdictFields);

    const lines = readFileSync(join(root, '.checktest', 'index.jsonl'), 'utf8')
      .trimEnd()
      .split('\n');
    expect(lines).toHaveLength(3);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();
  });
});

// (d)
describe('writeRunLog — failure semantics (never throws into the caller)', () => {
  it('an unwritable root returns a warning and throws nothing', () => {
    const root = tmpDir();
    chmodSync(root, 0o555);
    let warning: string | undefined;
    try {
      expect(() => {
        warning = writeRunLog(root, '{}', verdictFields);
      }).not.toThrow();
    } finally {
      chmodSync(root, 0o755);
    }
    expect(warning).toBeDefined();
    expect(warning).toContain('could not write run log');
  });

  it('a file where .checktest must be a dir → warning, no throw', () => {
    const root = tmpDir();
    writeFileSync(join(root, '.checktest'), 'not a dir', 'utf8');
    const warning = writeRunLog(root, '{}', verdictFields);
    expect(warning).toContain('could not write run log');
  });
});

// (e)
describe('resolveLogRoot — env override + cwd default', () => {
  const prev = process.env.CHECKTEST_LOG_DIR;
  afterEach(() => {
    if (prev === undefined) delete process.env.CHECKTEST_LOG_DIR;
    else process.env.CHECKTEST_LOG_DIR = prev;
  });

  it('honors CHECKTEST_LOG_DIR when set', () => {
    const dir = tmpDir();
    process.env.CHECKTEST_LOG_DIR = dir;
    expect(resolveLogRoot()).toBe(resolve(dir));
  });

  it('defaults to resolve(process.cwd()) when unset', () => {
    delete process.env.CHECKTEST_LOG_DIR;
    expect(resolveLogRoot()).toBe(resolve(process.cwd()));
  });
});

// (f)
describe('readLogStatus — index line count + last ts', () => {
  it('missing .checktest → { exists: false, runCount: 0, lastRunAt: null }', () => {
    const root = tmpDir();
    expect(readLogStatus(root)).toEqual({
      path: join(root, '.checktest'),
      exists: false,
      runCount: 0,
      lastRunAt: null,
    });
  });

  it('existing .checktest with no index → exists true, runCount 0, lastRunAt null', () => {
    const root = tmpDir();
    mkdirSync(join(root, '.checktest'), { recursive: true });
    expect(readLogStatus(root)).toEqual({
      path: join(root, '.checktest'),
      exists: true,
      runCount: 0,
      lastRunAt: null,
    });
  });

  it('counts index lines and reports the last line ts', () => {
    const root = tmpDir();
    for (let i = 0; i < 3; i += 1) writeRunLog(root, '{}', verdictFields);

    const lines = readFileSync(join(root, '.checktest', 'index.jsonl'), 'utf8')
      .trimEnd()
      .split('\n');
    const lastTs = JSON.parse(lines[lines.length - 1]).ts;

    const status = readLogStatus(root);
    expect(status.exists).toBe(true);
    expect(status.runCount).toBe(3);
    expect(status.lastRunAt).toBe(lastTs);
    expect(status.path).toBe(join(root, '.checktest'));
  });
});

// (g)
describe('writeRunLog — .gitignore via the T1 helper', () => {
  it('appends `.checktest/` with the plan marker once; a second write is a no-op', () => {
    const root = tmpDir();
    const giPath = join(root, '.gitignore');

    expect(writeRunLog(root, '{}', verdictFields)).toBeUndefined();
    const first = readFileSync(giPath, 'utf8');
    expect(first).toContain(`${GITIGNORE_MARKER}\n.checktest/\n`);
    expect(first.match(/\.checktest\//g) ?? []).toHaveLength(1);

    expect(writeRunLog(root, '{}', verdictFields)).toBeUndefined();
    expect(readFileSync(giPath, 'utf8')).toBe(first);
  });
});
