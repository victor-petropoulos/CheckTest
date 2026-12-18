/**
 * Integration tests for the T3 run-log wiring in `src/cli.ts` (plan T3, E1
 * composition). Every case runs `main([...])` in-process with `CHECKTEST_LOG_DIR`
 * pointed at a fresh tmp root, so nothing touches the repo `.checktest/` or the
 * repo `.gitignore`.
 *
 * Acceptance cases (plan T3 (a)-(h)):
 *   (a) a successful check writes runs/*.json == the printed report + one index line
 *   (b) the root `.gitignore` gains `.checktest/`
 *   (c) `--no-log` writes no `.checktest/`, leaves `.gitignore` byte-identical,
 *       stdout byte-identical to the logged run
 *   (d) `--no-log --provenance <p>` still writes the provenance sidecar
 *   (e) `--format sarif` still writes a JSON report file under `.checktest/runs/`
 *   (f) `--help` includes the `--no-log` line
 *   (g) an unwritable log root still succeeds: stdout byte-identical, warning on
 *       stderr, exit code unchanged
 *   (h) a no-adapter run writes runs/*.json == stdout byte-for-byte + an
 *       UNSUPPORTED/exit-2 index line; the `--no-log` variant writes nothing
 */

import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { main } from '../src/cli';

const FIXTURE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');

let stdout = '';
let stderr = '';
let stdoutSpy: jest.SpyInstance;
let stderrSpy: jest.SpyInstance;

const roots: string[] = [];
const prevLogDir = process.env.CHECKTEST_LOG_DIR;

function freshRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ct-cli-runlog-'));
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

const ZERO_SUMMARY = { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 };

describe('T3 run-log wiring — verdict path', () => {
  it('(a)(b) writes runs/*.json == stdout and one index line, and gitignores .checktest/', () => {
    const root = freshRoot();
    useRoot(root);

    const code = main(['--test', FIXTURE, '--type', 'UNIT']);
    expect(code).toBe(0);
    expect(stderr).toBe('');

    const files = runFiles(root);
    expect(files).toHaveLength(1);
    const written = readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8');
    // Byte-identical to the printed report (stdout is the report + a newline).
    expect(written).toBe(stdout.replace(/\n$/, ''));
    expect(JSON.parse(written)).toEqual(JSON.parse(stdout));

    const lines = indexLines(root);
    expect(lines).toHaveLength(1);
    const idx = lines[0];
    expect(typeof idx.ts).toBe('string');
    expect(idx.test).toBe(FIXTURE);
    expect(idx.rules).toEqual(['CT-INT-001']);
    expect(idx.exitCode).toBe(0);
    expect(idx.summary).toEqual((JSON.parse(stdout) as { summary: unknown }).summary);
    expect(idx.reportPath).toBe(`.checktest/runs/${files[0]}`);

    // (b)
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('.checktest/');
  });

  it('(a2) index line v2 links run_identity, source_revision, and config_fingerprint to the report', () => {
    const root = freshRoot();
    useRoot(root);
    const rev = 'abc123def456';

    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--source-revision', rev]);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    const report = JSON.parse(stdout) as {
      run_identity: { id: string; revPinned: boolean };
      repository: { revision: string };
      config: { fingerprint: string };
    };
    const idx = indexLines(root)[0];
    expect(idx.logSchemaVersion).toBe(2);
    expect(idx.run_identity).toEqual(report.run_identity);
    expect(idx.source_revision).toBe(rev);
    expect(idx.config_fingerprint).toBe(report.config.fingerprint);
    // The report itself keeps repository.revision; no raw argv enters the wire.
    expect(report.repository.revision).toBe(rev);
  });

  it('(c) --no-log writes no .checktest, leaves .gitignore byte-identical, stdout byte-identical', () => {
    const loggedRoot = freshRoot();
    useRoot(loggedRoot);
    main(['--test', FIXTURE, '--type', 'UNIT']);
    const loggedStdout = stdout;

    const noLogRoot = freshRoot();
    useRoot(noLogRoot);
    writeFileSync(join(noLogRoot, '.gitignore'), 'existing-entry/\n', 'utf8');

    stdout = '';
    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--no-log']);
    expect(code).toBe(0);
    expect(stdout).toBe(loggedStdout);
    expect(existsSync(join(noLogRoot, '.checktest'))).toBe(false);
    expect(readFileSync(join(noLogRoot, '.gitignore'), 'utf8')).toBe('existing-entry/\n');
  });

  it('(d) --no-log --provenance still writes the provenance sidecar', () => {
    const root = freshRoot();
    useRoot(root);
    const provPath = join(root, 'prov.json');

    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--no-log', '--provenance', provPath]);
    expect(code).toBe(0);
    expect(existsSync(provPath)).toBe(true);
    expect(existsSync(join(root, '.checktest'))).toBe(false);
  });

  it('(e) --format sarif still writes the full JSON report under runs/', () => {
    const root = freshRoot();
    useRoot(root);

    const code = main(['--test', FIXTURE, '--type', 'UNIT', '--format', 'sarif']);
    expect(code).toBe(0);

    const files = runFiles(root);
    expect(files).toHaveLength(1);
    const written = JSON.parse(readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8')) as {
      schemaVersion?: string;
      test?: unknown;
    };
    // The logged artifact is the JSON report even though stdout is SARIF.
    expect(written.schemaVersion).toBe('0.6');
    expect(written.test).toBeDefined();
  });

  it('(f) --help includes the --no-log line', () => {
    const code = main(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--no-log');
  });

  it('(g) an unwritable log root still succeeds: stdout byte-identical, warning, exit unchanged', () => {
    const okRoot = freshRoot();
    useRoot(okRoot);
    const okCode = main(['--test', FIXTURE, '--type', 'UNIT']);
    const okStdout = stdout;
    expect(okCode).toBe(0);

    const badRoot = freshRoot();
    useRoot(badRoot);
    chmodSync(badRoot, 0o555);
    try {
      stdout = '';
      stderr = '';
      const code = main(['--test', FIXTURE, '--type', 'UNIT']);
      expect(code).toBe(okCode);
      expect(stdout).toBe(okStdout);
      expect(stderr).toContain('checktest: warning: could not write run log');
    } finally {
      chmodSync(badRoot, 0o755);
    }
  });
});

describe('T3 run-log wiring — no-adapter path (Amendment A)', () => {
  it('(h) writes runs/*.json == stdout byte-for-byte + UNSUPPORTED index; --no-log writes nothing', () => {
    const root = freshRoot();
    useRoot(root);
    const rs = join(root, 'sample.test.rs'); // no adapter claims .rs
    writeFileSync(rs, 'fn test_x() {}\n', 'utf8');

    const code = main(['--test', rs, '--type', 'UNIT']);
    expect(code).toBe(2);
    expect(stderr).toContain('UNSUPPORTED');

    const files = runFiles(root);
    expect(files).toHaveLength(1);
    const written = readFileSync(join(root, '.checktest', 'runs', files[0]), 'utf8');
    expect(written).toBe(stdout.replace(/\n$/, ''));

    const idx = indexLines(root)[0];
    expect(idx.adapter).toBeNull();
    expect(idx.reasonCode).toBe('NO_ADAPTER_MATCHED');
    expect(idx.analysisStatus).toBe('UNSUPPORTED');
    expect(idx.evaluationStatus).toBe('FAILED');
    expect(idx.completeness).toBe('NOT_APPLICABLE');
    expect(idx.exitCode).toBe(2);
    expect(idx.summary).toEqual(ZERO_SUMMARY);
    expect(idx.reportPath).toBe(`.checktest/runs/${files[0]}`);

    // --no-log variant: nothing written, .gitignore untouched.
    const noLogRoot = freshRoot();
    useRoot(noLogRoot);
    writeFileSync(join(noLogRoot, '.gitignore'), 'keep-me/\n', 'utf8');
    const rs2 = join(noLogRoot, 'sample.test.rs');
    writeFileSync(rs2, 'fn test_x() {}\n', 'utf8');

    stdout = '';
    const code2 = main(['--test', rs2, '--type', 'UNIT', '--no-log']);
    expect(code2).toBe(2);
    expect(existsSync(join(noLogRoot, '.checktest'))).toBe(false);
    expect(readFileSync(join(noLogRoot, '.gitignore'), 'utf8')).toBe('keep-me/\n');
  });
});
