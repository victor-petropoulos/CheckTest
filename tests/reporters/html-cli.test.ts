/**
 * P6.2 CLI format tests — `checktest check --format html|markdown`
 * (owner ruling D-20261218-4; docs/report-viewer-spec.md §7).
 *
 * Pins:
 *   1. `--format html` emits an offline HTML report on stdout;
 *   2. `--format markdown` emits the concise Markdown summary on stdout;
 *   3. default (and explicit --format json) JSON stays byte-identical and
 *      opt-in only;
 *   4. unsupported --format lists the extended format set;
 *   5. a configured policy is surfaced in the HTML report while leaving
 *      outcomes unchanged.
 */

import { join } from 'path';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

import { main } from '../../src/cli';

const CASE_ROOT = join(__dirname, '..', 'fixtures', 'ct-int-001');

function fixture(caseName: string, file = 'sample.test.ts'): string {
  return join(CASE_ROOT, caseName, file);
}

let stdout = '';
let stderr = '';
let stdoutSpy: jest.SpyInstance;
let stderrSpy: jest.SpyInstance;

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

function run(args: string[]): { code: number; stdout: string; stderr: string } {
  stdout = '';
  stderr = '';
  const code = main(args);
  return { code, stdout, stderr };
}

const tmpDirs: string[] = [];
afterAll(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function writeConfig(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'ct-p62-html-'));
  tmpDirs.push(dir);
  const path = join(dir, 'checktest.config.json');
  writeFileSync(path, JSON.stringify(content), 'utf8');
  return path;
}

describe('CLI --format html / markdown (P6.2)', () => {
  it('--format html emits an offline HTML report with the hierarchy on stdout', () => {
    const result = run(['--test', fixture('case-02-no-assertion'), '--type', 'UNIT', '--format', 'html', '--no-log']);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.startsWith('<!doctype html>')).toBe(true);
    expect(result.stdout).toContain('1. Analysis completed');
    expect(result.stdout).toContain('3. Limitations');
    expect(result.stdout).toContain('4. Findings');
    expect(result.stdout).toContain('CT-INT-001');
    expect(result.stdout).toContain('FAIL');
    expect(result.stdout).toContain('7. Policy action');
    expect(result.stdout).toContain('Policy disposition not available');
    expect(result.stdout).toContain('<footer');
  });

  it('--format markdown emits the concise Markdown summary on stdout', () => {
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'markdown',
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout.startsWith('# CheckTest report')).toBe(true);
    expect(result.stdout).toContain('Analysis completed');
    expect(result.stdout).toContain('## 4. Findings');
    expect(result.stdout).toContain('CT-INT-001');
    expect(result.stdout).toContain('No baseline supplied — no comparison performed.');
    expect(result.stdout).toContain('Policy disposition not available');
  });

  it('default format stays JSON and is byte-identical to explicit --format json', () => {
    const defaultRun = run(['--test', fixture('case-02-no-assertion'), '--type', 'UNIT', '--no-log']);
    const explicitRun = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'json',
      '--no-log',
    ]);
    expect(defaultRun.code).toBe(0);
    expect(explicitRun.code).toBe(0);
    expect(defaultRun.stdout).toBe(explicitRun.stdout);
    expect(defaultRun.stdout.startsWith('{')).toBe(true);
    expect(defaultRun.stdout).not.toContain('<!doctype html>');
    expect(defaultRun.stdout).not.toContain('# CheckTest report');
    const parsed = JSON.parse(defaultRun.stdout) as Record<string, unknown>;
    expect(parsed.schemaVersion).toBe('0.6');
    expect(parsed.$schema).toBeUndefined();
  });

  it('unsupported --format still exits 1 and lists the extended formats', () => {
    const result = run(['--test', fixture('case-01-standard-assertion'), '--type', 'UNIT', '--format', 'xml']);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain("unsupported --format 'xml'");
    expect(result.stderr).toContain('html');
    expect(result.stderr).toContain('markdown');
  });

  it('surfaces a configured policy disposition in the HTML report without rewriting outcomes', () => {
    const configPath = writeConfig({ policy: {} });
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--config',
      configPath,
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('7. Policy action');
    expect(result.stdout).toContain('WARNED');
    expect(result.stdout).toContain('Policy disposition — NOT a test outcome');
    expect(result.stdout).toContain('existing_failures');
    // The recorded finding outcome is unchanged by policy.
    expect(result.stdout).toContain('data-outcome="FAIL"');
  });

  it('discloses INCOMPLETE analysis before findings in the HTML report', () => {
    const result = run([
      '--test',
      fixture('case-09-partial-collection'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    const noticeAt = result.stdout.indexOf('Analysis is INCOMPLETE');
    const findingsAt = result.stdout.indexOf('id="section-findings"');
    expect(noticeAt).toBeGreaterThanOrEqual(0);
    expect(noticeAt).toBeLessThan(findingsAt);
  });
});

describe('CLI --baseline (P6.4, D-20261218-6)', () => {
  function createBaseline(testPath: string): string {
    const dir = mkdtempSync(join(tmpdir(), 'ct-p64-baseline-'));
    tmpDirs.push(dir);
    const path = join(dir, 'baseline.json');
    const created = run(['baseline', 'create', '--test', testPath, '--type', 'UNIT', '--baseline', path]);
    expect(created.code).toBe(0);
    return path;
  }

  it('--format html with --baseline embeds the comparison section with counts', () => {
    const baseline = createBaseline(fixture('case-02-no-assertion'));
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--baseline',
      baseline,
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('6. Baseline changes');
    expect(result.stdout).toContain('Comparison status: PARTIAL');
    expect(result.stdout).toContain('REPOSITORY_IDENTITY_UNKNOWN');
    expect(result.stdout).toContain('<th scope="row">persistent</th><td>1</td>');
    expect(result.stdout).not.toContain('No baseline supplied');
  });

  it('--format markdown with --baseline includes the baseline comparison lines', () => {
    const baseline = createBaseline(fixture('case-02-no-assertion'));
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'markdown',
      '--baseline',
      baseline,
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('## 6. Baseline changes');
    expect(result.stdout).toContain('Comparison status: PARTIAL');
    expect(result.stdout).toContain('| persistent | 1 |');
    expect(result.stdout).not.toContain('No baseline supplied');
  });

  it('--baseline with --format html renders an incompatible baseline as not comparable (exit unchanged)', () => {
    const baseline = createBaseline(fixture('case-02-no-assertion'));
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'INTEGRATION',
      '--format',
      'html',
      '--baseline',
      baseline,
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('not comparable');
    expect(result.stdout).toContain('SCOPE_INCOMPATIBLE');
    expect(result.stdout).not.toContain('class="baseline-counts"');
  });

  it('--baseline with json or sarif format (including default) is a usage error (exit 1)', () => {
    const baseline = createBaseline(fixture('case-02-no-assertion'));
    const base = ['--test', fixture('case-02-no-assertion'), '--type', 'UNIT', '--baseline', baseline, '--no-log'];
    const defaultRun = run(base);
    expect(defaultRun.code).toBe(1);
    expect(defaultRun.stdout).toBe('');
    expect(defaultRun.stderr).toContain("'--baseline' requires --format html or markdown");
    const jsonRun = run([...base, '--format', 'json']);
    expect(jsonRun.code).toBe(1);
    expect(jsonRun.stdout).toBe('');
    expect(jsonRun.stderr).toContain("'--baseline' requires --format html or markdown");
    const sarifRun = run([...base, '--format', 'sarif']);
    expect(sarifRun.code).toBe(1);
    expect(sarifRun.stdout).toBe('');
    expect(sarifRun.stderr).toContain("'--baseline' requires --format html or markdown");
  });

  it('--baseline with a missing path is a clear usage error (exit 1)', () => {
    const missing = join(tmpdir(), 'ct-p64-does-not-exist-baseline.json');
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--baseline',
      missing,
      '--no-log',
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('baseline not found');
  });

  it('--baseline with a malformed baseline is a clear usage error (exit 1)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ct-p64-corrupt-'));
    tmpDirs.push(dir);
    const corrupt = join(dir, 'corrupt.json');
    writeFileSync(corrupt, '{"baselineFormatVersion": 1, "nope": true}', 'utf8');
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--baseline',
      corrupt,
      '--no-log',
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('invalid baseline');
  });

  it('--baseline with an empty value is a clear usage error (exit 1)', () => {
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--format',
      'html',
      '--baseline',
      '',
      '--no-log',
    ]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('missing value for --baseline');
  });

  it('--help lists the check --baseline flag', () => {
    const result = run(['--help']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('--baseline <path>  baseline file to compare against');
  });
});

describe('CLI check jest-report flags (parseArgs coverage)', () => {
  it('parses --jest-report and --jest-source-revision', () => {
    const jestReport = join(__dirname, '..', 'fixtures', 'jest-clean-pass.json');
    const result = run([
      '--test',
      fixture('case-02-no-assertion'),
      '--type',
      'UNIT',
      '--jest-report',
      jestReport,
      '--jest-source-revision',
      'unknown',
      '--no-log',
    ]);
    expect(result.code).toBe(0);
    expect(result.stderr).toBe('');
    const report = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(report.analysisStatus).toBe('SUCCESS');
    expect(report.evaluationStatus).toBe('EVALUATED');
  });
});
