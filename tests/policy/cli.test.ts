/**
 * CLI policy boundary integration tests (P4.2; docs/policy-contract.md).
 *
 * Drives main() in-process against real fixtures and explicit --config files:
 *   - disposition + exit code per reachable condition;
 *   - report bytes/outcomes unchanged with a policy configured;
 *   - ignore on INDETERMINATE leaves INDETERMINATE; ignore ≠ PASS;
 *   - incomplete analysis never silently passes;
 *   - exit-code mapping for an underlying no-verdict (exit 2) run;
 *   - exceptions disclosed; config validation fails closed (exit 1).
 */

import { join } from 'path';
import { writeFileSync } from 'fs';

import { main } from '../../src/cli';
import { cleanupTmpDirs, makeTmpDir } from './helpers';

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

afterAll(() => cleanupTmpDirs());

let configCounter = 0;
function writeConfig(fileName: string, content: unknown): string {
  const dir = makeTmpDir('ct-policy-cli-');
  const path = join(dir, `${fileName}-${configCounter++}.json`);
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content), 'utf8');
  return path;
}

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: string[]): CliResult {
  stdout = '';
  stderr = '';
  const code = main(args);
  return { code, stdout, stderr };
}

function checkArgs(file: string, type = 'UNIT'): string[] {
  return ['--test', file, '--type', type, '--no-log'];
}

function runWithPolicy(file: string, policy: unknown, extra: { config?: Record<string, unknown>; type?: string } = {}) {
  const configPath = writeConfig('policy', {
    ...(extra.config ?? {}),
    ...(policy !== undefined ? { policy } : {}),
  });
  return runCli([...checkArgs(file, extra.type), '--config', configPath]);
}

function reportOf(result: CliResult): Record<string, any> {
  return JSON.parse(result.stdout) as Record<string, any>;
}

const ALL_IGNORE = {
  new_failures: 'ignore',
  existing_failures: 'ignore',
  indeterminate: 'ignore',
  incomplete_analysis: 'ignore',
  unsupported_capability: 'ignore',
  not_applicable: 'ignore',
} as const;

describe('policy absent — existing behavior unchanged', () => {
  it('FAIL still exits 0 with empty stderr; no-verdict still exits 2 with empty stderr', () => {
    const fail = runCli(checkArgs(fixture('case-02-no-assertion')));
    expect(fail.code).toBe(0);
    expect(fail.stderr).toBe('');
    expect(reportOf(fail).ruleResults[0].result).toBe('FAIL');

    const noVerdict = runCli(checkArgs(fixture('case-11-collector-failure', 'broken.test.ts')));
    expect(noVerdict.code).toBe(2);
    expect(noVerdict.stderr).toBe('');
  });
});

describe('CLI policy boundary — FAIL conditions', () => {
  it('existing_failures=block → exit 1, BLOCKED disclosed, report bytes + FAIL outcome unchanged', () => {
    const plain = runCli(checkArgs(fixture('case-02-no-assertion')));
    const blocked = runWithPolicy(fixture('case-02-no-assertion'), { existing_failures: 'block' });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toBe(plain.stdout);
    expect(reportOf(blocked).ruleResults[0].result).toBe('FAIL');
    expect(blocked.stderr).toContain('checktest: policy: BLOCKED (existing_failures=block:1)');
    expect(blocked.stderr).not.toContain('new_failures');
  });

  it('existing_failures=warn → exit 0, WARNED visible, FAIL unchanged', () => {
    const plain = runCli(checkArgs(fixture('case-02-no-assertion')));
    const warned = runWithPolicy(fixture('case-02-no-assertion'), { existing_failures: 'warn' });
    expect(warned.code).toBe(0);
    expect(warned.stdout).toBe(plain.stdout);
    expect(reportOf(warned).ruleResults[0].result).toBe('FAIL');
    expect(warned.stderr).toContain('checktest: policy: WARNED (existing_failures=warn:1)');
  });

  it('existing_failures=ignore → exit 0, CLEAR disclosed (ignore ≠ PASS), FAIL stays in report', () => {
    const plain = runCli(checkArgs(fixture('case-02-no-assertion')));
    const ignored = runWithPolicy(fixture('case-02-no-assertion'), { existing_failures: 'ignore' });
    expect(ignored.code).toBe(0);
    expect(ignored.stdout).toBe(plain.stdout);
    const json = reportOf(ignored);
    expect(json.ruleResults[0].result).toBe('FAIL');
    expect(json.summary.fail).toBe(1);
    expect(ignored.stderr).toContain('checktest: policy: CLEAR (existing_failures=ignore:1)');
  });

  it('default policy ({}) on a FAIL run warns (no fabricated new_failures block without a baseline)', () => {
    const result = runWithPolicy(fixture('case-02-no-assertion'), {});
    expect(result.code).toBe(0);
    expect(result.stderr).toContain('checktest: policy: WARNED (existing_failures=warn:1)');
  });
});

describe('CLI policy boundary — indeterminate ≠ fail', () => {
  // case-12: SUCCESS / COMPLETE / INDETERMINATE (unknown classification; no --type).
  const FILE = fixture('case-12-unknown-classification');
  const ARGS = (file: string) => ['--test', file, '--no-log'];

  it('INDETERMINATE does not trigger failure conditions even when they block', () => {
    const plain = runCli(ARGS(FILE));
    expect(reportOf(plain).ruleResults[0].result).toBe('INDETERMINATE');
    const configPath = writeConfig('policy', {
      policy: {
        ...ALL_IGNORE,
        new_failures: 'block',
        existing_failures: 'block',
        indeterminate: 'block',
      },
    });
    const result = runCli([...ARGS(FILE), '--config', configPath]);
    expect(result.code).toBe(1);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).ruleResults[0].result).toBe('INDETERMINATE');
    expect(result.stderr).toContain('checktest: policy: BLOCKED (indeterminate=block:1)');
    expect(result.stderr).not.toContain('new_failures');
    expect(result.stderr).not.toContain('existing_failures');
  });

  it('indeterminate=ignore keeps INDETERMINATE and exit 0 (never PASS/fail)', () => {
    const plain = runCli(ARGS(FILE));
    const configPath = writeConfig('policy', {
      policy: { ...ALL_IGNORE, new_failures: 'block', existing_failures: 'block' },
    });
    const result = runCli([...ARGS(FILE), '--config', configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).ruleResults[0].result).toBe('INDETERMINATE');
    expect(result.stderr).toContain('checktest: policy: CLEAR (indeterminate=ignore:1)');
  });

  it('indeterminate=warn → exit 0 with visible warning and unchanged report', () => {
    const plain = runCli(ARGS(FILE));
    const configPath = writeConfig('policy', { policy: { ...ALL_IGNORE, indeterminate: 'warn' } });
    const result = runCli([...ARGS(FILE), '--config', configPath]);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).ruleResults[0].result).toBe('INDETERMINATE');
    expect(result.stderr).toContain('checktest: policy: WARNED (indeterminate=warn:1)');
  });
});

describe('CLI policy boundary — unsupported_capability split', () => {
  // case-10: analysisStatus UNSUPPORTED, rule result INDETERMINATE.
  const FILE = fixture('case-10-unsupported-framework');

  it('unsupported analysis INDETERMINATE classifies under unsupported_capability, not indeterminate', () => {
    const plain = runCli(checkArgs(FILE));
    const blocked = runWithPolicy(FILE, {
      ...ALL_IGNORE,
      indeterminate: 'ignore',
      unsupported_capability: 'block',
    });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toBe(plain.stdout);
    expect(reportOf(blocked).analysisStatus).toBe('UNSUPPORTED');
    expect(reportOf(blocked).ruleResults[0].result).toBe('INDETERMINATE');
    expect(blocked.stderr).toContain('checktest: policy: BLOCKED (unsupported_capability=block:1)');
    expect(blocked.stderr).not.toContain('indeterminate=');

    const other = runWithPolicy(FILE, {
      ...ALL_IGNORE,
      indeterminate: 'block',
      unsupported_capability: 'ignore',
    });
    expect(other.code).toBe(0);
    expect(other.stderr).toContain('checktest: policy: CLEAR (unsupported_capability=ignore:1)');
  });
});

describe('CLI policy boundary — incomplete analysis cannot silently pass', () => {
  // case-09: SUCCESS / INCOMPLETE / INDETERMINATE.
  const FILE = fixture('case-09-partial-collection');

  it('incomplete_analysis=block → exit 1, completeness stays INCOMPLETE', () => {
    const plain = runCli(checkArgs(FILE));
    const result = runWithPolicy(FILE, { ...ALL_IGNORE, incomplete_analysis: 'block' });
    expect(result.code).toBe(1);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).completeness).toBe('INCOMPLETE');
    expect(result.stderr).toContain('checktest: policy: BLOCKED (indeterminate=ignore:1, incomplete_analysis=block:1)');
  });

  it('incomplete_analysis=warn (default) → exit 0 WARNED, completeness stays INCOMPLETE', () => {
    const plain = runCli(checkArgs(FILE));
    const result = runWithPolicy(FILE, {});
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).completeness).toBe('INCOMPLETE');
    expect(result.stderr).toContain('checktest: policy: WARNED');
    expect(result.stderr).toContain('incomplete_analysis=warn:1');
  });

  it('incomplete_analysis=ignore → exit 0 but still disclosed on stderr and INCOMPLETE in report', () => {
    const plain = runCli(checkArgs(FILE));
    const result = runWithPolicy(FILE, { ...ALL_IGNORE });
    expect(result.code).toBe(0);
    expect(result.stdout).toBe(plain.stdout);
    expect(reportOf(result).completeness).toBe('INCOMPLETE');
    expect(reportOf(result).ruleResults[0].result).toBe('INDETERMINATE');
    expect(result.stderr).toContain('checktest: policy: CLEAR');
    expect(result.stderr).toContain('incomplete_analysis=ignore:1');
  });
});

describe('CLI policy boundary — open question: underlying run already exit 2 (no verdict)', () => {
  // case-11: FAILED analysis (no scope reached a verdict) → legacy exit 2.
  const FILE = fixture('case-11-collector-failure', 'broken.test.ts');

  it('policy configured: disposition governs exit (block→1, warn→0 + visible warning); report bytes stay identical', () => {
    const plain = runCli(checkArgs(FILE));
    expect(plain.code).toBe(2);

    const blocked = runWithPolicy(FILE, { ...ALL_IGNORE, incomplete_analysis: 'block' });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toBe(plain.stdout);
    expect(reportOf(blocked).analysisStatus).toBe('FAILED');
    expect(reportOf(blocked).evaluationStatus).toBe('FAILED');
    expect(reportOf(blocked).ruleResults).toEqual([]);
    expect(blocked.stderr).toContain('checktest: policy: BLOCKED (incomplete_analysis=block:1)');

    const warned = runWithPolicy(FILE, {});
    expect(warned.code).toBe(0);
    expect(warned.stdout).toBe(plain.stdout);
    expect(reportOf(warned).evaluationStatus).toBe('FAILED');
    expect(warned.stderr).toContain('checktest: policy: WARNED (incomplete_analysis=warn:1)');

    const ignored = runWithPolicy(FILE, { ...ALL_IGNORE });
    expect(ignored.code).toBe(0);
    expect(ignored.stdout).toBe(plain.stdout);
    expect(reportOf(ignored).analysisStatus).toBe('FAILED');
    expect(ignored.stderr).toContain('incomplete_analysis=ignore:1');
  });

  it('no-tests file (case-18, legacy exit 2) follows the same disposition mapping', () => {
    const FILE = fixture('case-18-no-tests');
    const plain = runCli(checkArgs(FILE));
    expect(plain.code).toBe(2);

    const blocked = runWithPolicy(FILE, { ...ALL_IGNORE, incomplete_analysis: 'block' });
    expect(blocked.code).toBe(1);
    expect(blocked.stdout).toBe(plain.stdout);
    expect(blocked.stderr).toContain('incomplete_analysis=block:1');
  });
});

describe('CLI policy boundary — exceptions and config validation', () => {
  it('applied exception overrides action and is disclosed', () => {
    const result = runWithPolicy(fixture('case-02-no-assertion'), {
      existing_failures: 'block',
      exceptions: [
        { rule: 'CT-INT-001', condition: 'existing_failures', action: 'ignore', reason: 'tracked in issue #1' },
      ],
    });
    expect(result.code).toBe(0);
    expect(reportOf(result).ruleResults[0].result).toBe('FAIL');
    expect(result.stderr).toContain('existing_failures=ignore:1[exception CT-INT-001/existing_failures→ignore]');
  });

  it('rule-only exception applies and a condition-specific one beats it', () => {
    const ruleOnly = runWithPolicy(fixture('case-02-no-assertion'), {
      existing_failures: 'block',
      exceptions: [{ rule: 'CT-INT-001', action: 'warn', reason: 'rule-wide' }],
    });
    expect(ruleOnly.code).toBe(0);
    expect(ruleOnly.stderr).toContain('checktest: policy: WARNED');

    const specific = runWithPolicy(fixture('case-02-no-assertion'), {
      existing_failures: 'block',
      exceptions: [
        { rule: 'CT-INT-001', action: 'warn', reason: 'rule-wide' },
        { rule: 'CT-INT-001', condition: 'existing_failures', action: 'ignore', reason: 'specific' },
      ],
    });
    expect(specific.code).toBe(0);
    expect(specific.stderr).toContain('existing_failures=ignore:1');
  });

  it('invalid policy config fails closed as usage error (exit 1, nothing on stdout)', () => {
    const cases: Array<[unknown, string]> = [
      [{ new_failure: 'block' }, "unknown policy key 'new_failure'"],
      [{ indeterminate: 'Block' }, "policy 'indeterminate' must be block|warn|ignore"],
      [{ exceptions: [{ rule: 'CT-NOPE-001', action: 'warn', reason: 'x' }] }, 'not a registered rule id'],
      [{ exceptions: [{ rule: 'CT-INT-001', action: 'warn', reason: '  ' }] }, 'non-empty string'],
    ];
    for (const [policy, message] of cases) {
      const result = runWithPolicy(fixture('case-02-no-assertion'), policy);
      expect(result.code).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('invalid --config:');
      expect(result.stderr).toContain(message);
    }
  });
});

describe('CLI policy boundary — report byte identity', () => {
  const cases = [
    fixture('case-02-no-assertion'),
    fixture('case-13-conflict'),
    fixture('case-10-unsupported-framework'),
    fixture('case-09-partial-collection'),
    fixture('case-11-collector-failure', 'broken.test.ts'),
  ];

  it('same --test produces identical report bytes with and without a policy config', () => {
    for (const file of cases) {
      const plain = runCli(checkArgs(file));
      const withPolicy = runWithPolicy(file, {});
      expect(withPolicy.stdout).toBe(plain.stdout);
    }
  });
});
