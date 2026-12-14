/**
 * CLI `--framework <name>` flag + top-level config `frameworkOverride` key —
 * §10 declared per-file framework override (P2-12).
 *
 * The override is a DECLARED identity input: no heuristic, no runtime
 * execution. Resolution: explicit override (flag beats config key, mirroring
 * `--source-revision` vs `sourceRevision`) > manifest-declared provenance >
 * detectFramework. With neither input set, output is byte-identical to
 * today's detection-only behavior (parity proof: sha256 of real CLI runs at
 * b5f19f3 vs post-change, see .opencode/scratch/limitations-p2/).
 *
 * Mixed interaction (documented): a mixed file stays MIXED -> UNSUPPORTED with
 * no per-test records when NO override is declared; a declared override wins
 * and the file is analyzed as the declared framework.
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';

import { main } from '../src/cli';

const CASE_ROOT = join(__dirname, 'fixtures', 'ct-int-001');
/** Mixed jest+vitest imports: detection reports 'mixed' -> UNSUPPORTED today. */
const MIXED = join(CASE_ROOT, 'case-15-mixed-framework', 'sample.test.ts');
/** `mocha`-import file detection reports 'unknown' -> UNSUPPORTED today. */
const UNKNOWN_FW = join(CASE_ROOT, 'case-10-unsupported-framework', 'sample.test.ts');
/** Plain jest file: detection reports 'jest' today. */
const JEST = join(CASE_ROOT, 'case-01-standard-assertion', 'sample.test.ts');

const TMP = join(process.env.TMPDIR || '/tmp', 'checktest-cli-framework-override');

function report(name: string, body: string): string {
  mkdirSync(TMP, { recursive: true });
  const p = join(TMP, name);
  writeFileSync(p, body, 'utf8');
  return p;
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

function reportJson(): Record<string, any> {
  return JSON.parse(stdout.trim()) as Record<string, any>;
}

function run(argv: string[]): number {
  stdout = '';
  return main(argv);
}

const BASE = ['--test', MIXED, '--type', 'UNIT'];

describe('framework override (§10, P2-12)', () => {
  it('A. --framework vitest analyzes a mixed file as vitest — override wins, no mixed', () => {
    const code = run([...BASE, '--framework', 'vitest']);
    expect(code).toBe(0);
    const json = reportJson();
    expect(json.schemaVersion).toBe('0.6');
    expect(json.test.framework).toBe('vitest');
    expect(json.analysisStatus).toBe('SUCCESS');
    expect(json.testResults).toHaveLength(1);
    expect(json.ruleResults[0].result).toBe('PASS');
    expect(JSON.stringify(json)).not.toContain('"framework":"mixed"');
  });

  it('B. config key frameworkOverride supplies the declared framework (unknown file)', () => {
    const cfg = report('fw-config.json', JSON.stringify({ frameworkOverride: 'vitest' }));
    const code = run(['--test', UNKNOWN_FW, '--type', 'UNIT', '--config', cfg]);
    expect(code).toBe(0);
    const json = reportJson();
    expect(json.test.framework).toBe('vitest');
    expect(json.analysisStatus).toBe('SUCCESS');
    expect(json.testResults).toHaveLength(1);
    expect(json.evidence.assertion_count.availability).toBe('KNOWN');
    expect(json.evidence.assertion_count.value).toBe(1);
  });

  it('C. --framework beats config frameworkOverride (explicit > config)', () => {
    const cfg = report('fw-config-vitest.json', JSON.stringify({ frameworkOverride: 'vitest' }));
    const code = run([...BASE, '--framework', 'jest', '--config', cfg]);
    expect(code).toBe(0);
    expect(reportJson().test.framework).toBe('jest');
  });

  it('D. unset (no flag, no key): mixed stays UNSUPPORTED with no per-test records', () => {
    const code = run([...BASE]);
    expect(code).toBe(0);
    const json = reportJson();
    expect(json.test.framework).toBe('mixed');
    expect(json.analysisStatus).toBe('UNSUPPORTED');
    expect(json.testResults).toHaveLength(0);
    expect(String(json.evidence.assertion_count.reason)).toContain("framework 'mixed' is outside");
  });

  it('E. an unknown declared framework fails closed (UNSUPPORTED, never a guess)', () => {
    const code = run(['--test', JEST, '--type', 'UNIT', '--framework', 'playwright']);
    expect(code).toBe(0);
    const json = reportJson();
    expect(json.test.framework).toBe('playwright');
    expect(json.analysisStatus).toBe('UNSUPPORTED');
    expect(String(json.evidence.assertion_count.reason)).toContain("framework 'playwright' is outside");
  });

  it('F. --help lists --framework', () => {
    const code = run(['--help']);
    expect(code).toBe(0);
    expect(stdout).toContain('--framework <name>');
  });
});
