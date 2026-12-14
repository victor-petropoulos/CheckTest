/**
 * §46 run-log limits (P1-1): `--log-max` / `--log-retention`.
 *
 * Covers, at both levels:
 *   (a) no limits = today's behavior byte-for-byte (every log kept, full body)
 *   (b) `--log-retention N` keeps the newest N run files + index lines
 *   (c) `--log-max` logs an oversized report as a small valid-JSON stub
 *   (d) invalid flag values are usage errors (exit 1), not crashes
 *   (e) best-effort negative control: a failing log root with the flags set
 *       leaves the exit code and stdout unchanged
 *   (f) `--help` lists both flags
 *
 * Uses tmp roots only — never the repo `.checktest/` or `.gitignore`.
 */

import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { main } from '../src/cli';
import { writeRunLog } from '../src/runlog';
import type { RunLogIndexFields } from '../src/runlog';

const FIXTURE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');

let stdout = '';
let stderr = '';
let stdoutSpy: jest.SpyInstance;
let stderrSpy: jest.SpyInstance;

const roots: string[] = [];
const prevLogDir = process.env.CHECKTEST_LOG_DIR;

function freshRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ct-log-limits-'));
  roots.push(dir);
  return dir;
}

function useRoot(dir: string): void {
  process.env.CHECKTEST_LOG_DIR = dir;
}

/** Names of the run-report files under `<root>/.checktest/runs`, or [] if none. */
function runFiles(root: string): string[] {
  const dir = join(root, '.checktest', 'runs');
  return existsSync(dir) ? readdirSync(dir) : [];
}

/** Parsed index lines under `<root>/.checktest/index.jsonl`, or [] if none. */
function indexLines(root: string): Record<string, unknown>[] {
  const path = join(root, '.checktest', 'index.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trimEnd()
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

const fields: RunLogIndexFields = {
  test: 'src/example.test.ts',
  rules: ['CT-INT-001'],
  exitCode: 0,
  analysisStatus: 'SUCCESS',
  evaluationStatus: 'EVALUATED',
  completeness: 'COMPLETE',
  adapter: 'typescript',
  summary: { total: 1, pass: 1, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
};

beforeEach(() => {
  stdout = '';
  stderr = '';
  stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    return true;
  });
  stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    return true;
  });
});

afterEach(() => {
  stdoutSpy.mockRestore();
  stderrSpy.mockRestore();
});

afterAll(() => {
  if (prevLogDir === undefined) delete process.env.CHECKTEST_LOG_DIR;
  else process.env.CHECKTEST_LOG_DIR = prevLogDir;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

describe('writeRunLog limits — unit', () => {
  it('(a) no limits object keeps every run file at full size (defaults unchanged)', () => {
    const root = freshRoot();
    for (let i = 0; i < 4; i += 1) expect(writeRunLog(root, `{"run":${i}}`, fields)).toBeUndefined();

    expect(runFiles(root)).toHaveLength(4);
    expect(indexLines(root)).toHaveLength(4);
    for (const name of runFiles(root)) {
      expect(readFileSync(join(root, '.checktest', 'runs', name), 'utf8')).toMatch(/^\{"run":\d\}$/);
    }
  });

  it('(b) retention keeps the newest N run files and index lines', () => {
    const root = freshRoot();
    for (let i = 0; i < 4; i += 1) writeRunLog(root, `{"run":${i}}`, fields, { retention: 2 });

    expect(runFiles(root)).toHaveLength(2);
    const lines = indexLines(root);
    expect(lines).toHaveLength(2);
    // Surviving pointers name surviving files; the two newest runs (2, 3) remain.
    for (const line of lines) {
      const name = String(line.reportPath).split('/').pop() as string;
      expect(runFiles(root)).toContain(name);
    }
    const bodies = runFiles(root).map((name) => readFileSync(join(root, '.checktest', 'runs', name), 'utf8'));
    expect(bodies.sort()).toEqual(['{"run":2}', '{"run":3}']);
  });

  it('(c) maxBytes logs an oversized report as a small valid-JSON stub, index line intact', () => {
    const root = freshRoot();
    const big = JSON.stringify({ pad: 'x'.repeat(5000) });
    expect(writeRunLog(root, big, fields, { maxBytes: 100 })).toBeUndefined();

    const files = runFiles(root);
    expect(files).toHaveLength(1);
    const body = readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8');
    expect(body.length).toBeLessThan(big.length);
    const parsed = JSON.parse(body) as { logTruncated: boolean; maxBytes: number; sizeBytes: number };
    expect(parsed.logTruncated).toBe(true);
    expect(parsed.maxBytes).toBe(100);
    expect(parsed.sizeBytes).toBe(Buffer.byteLength(big, 'utf8'));
    expect(indexLines(root)).toHaveLength(1);
  });

  it('(c2) a report within maxBytes is written byte-for-byte, not stubbed', () => {
    const root = freshRoot();
    const small = JSON.stringify({ ok: true });
    writeRunLog(root, small, fields, { maxBytes: 100 });
    const files = runFiles(root);
    expect(readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8')).toBe(small);
  });
});

describe('CLI — §46 flags', () => {
  it('(f) --help lists both flags', () => {
    const code = main(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--log-max');
    expect(stdout).toContain('--log-retention');
  });

  it('--log-retention end-to-end: three checks leave two run files', () => {
    const root = freshRoot();
    useRoot(root);
    for (let i = 0; i < 3; i += 1) {
      expect(main(['--test', FIXTURE, '--type', 'UNIT', '--log-retention', '2'])).toBe(0);
    }
    expect(runFiles(root)).toHaveLength(2);
    expect(indexLines(root)).toHaveLength(2);
  });

  it('--log-max end-to-end: the logged file is a truncation stub', () => {
    const root = freshRoot();
    useRoot(root);
    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--log-max', '32']);
    expect(code).toBe(0);
    const files = runFiles(root);
    expect(files).toHaveLength(1);
    const body = JSON.parse(readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8')) as {
      logTruncated?: boolean;
    };
    expect(body.logTruncated).toBe(true);
  });

  it('(d) invalid values are usage errors (exit 1), not crashes', () => {
    for (const argv of [
      ['--test', FIXTURE, '--log-retention', '0'],
      ['--test', FIXTURE, '--log-retention', 'abc'],
      ['--test', FIXTURE, '--log-retention', '-1'],
      ['--test', FIXTURE, '--log-max', '0'],
      ['--test', FIXTURE, '--log-max', '1.5'],
      ['--test', FIXTURE, '--log-max'],
    ]) {
      stdout = '';
      stderr = '';
      expect(main(argv)).toBe(1);
      expect(stderr).toContain('checktest:');
      expect(stdout).toBe('');
    }
  });

  it('(e) an unwritable log root with the flags set keeps exit code and stdout unchanged', () => {
    const okRoot = freshRoot();
    useRoot(okRoot);
    const okCode = main(['--test', FIXTURE, '--type', 'UNIT', '--log-max', '100', '--log-retention', '1']);
    const okStdout = stdout;
    expect(okCode).toBe(0);

    const badRoot = freshRoot();
    useRoot(badRoot);
    chmodSync(badRoot, 0o555);
    try {
      stdout = '';
      stderr = '';
      const code = main(['--test', FIXTURE, '--type', 'UNIT', '--log-max', '100', '--log-retention', '1']);
      expect(code).toBe(okCode);
      expect(stdout).toBe(okStdout);
      expect(stderr).toContain('checktest: warning: could not write run log');
      expect(existsSync(join(badRoot, '.checktest'))).toBe(false);
    } finally {
      chmodSync(badRoot, 0o755);
    }
  });

  it('(e2) --no-log wins over both flags (nothing written)', () => {
    const root = freshRoot();
    useRoot(root);
    writeFileSync(join(root, '.gitignore'), 'keep-me/\n', 'utf8');
    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--no-log', '--log-max', '100', '--log-retention', '1']);
    expect(code).toBe(0);
    expect(existsSync(join(root, '.checktest'))).toBe(false);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('keep-me/\n');
  });
});
