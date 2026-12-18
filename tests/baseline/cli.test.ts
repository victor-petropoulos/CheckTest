/**
 * CLI integration tests for the `baseline` subcommand family (P3.2;
 * docs/baseline-contract.md §2). Every case runs `main([...])` in-process.
 *
 * Coverage:
 *   - usage/help/version + rejected flags (exit 1);
 *   - `baseline create` (explicit --baseline, default path, --repository-id,
 *     explicit --config, no implicit config discovery, refuse-existing,
 *     write failure);
 *   - `baseline validate` (valid, missing, malformed, unsupported version,
 *     invalid, read-only);
 *   - `baseline compare` (comparability status + category counts/entries,
 *     --repository-id current-side identity, missing/invalid baseline rejected
 *     before the current run);
 *   - `baseline update` (replace existing valid, missing/invalid/malformed
 *     targets rejected without modification, prior preserved on write failure);
 *   - `.gitignore` untouched and no run-log side effects for every command.
 */

import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { join, relative } from 'path';

import { main } from '../../src/cli';
import { validateBaselineText } from '../../src/baseline';
import { cleanupTmpDirs, tmpDir, validBaseline } from './helpers';

const TS_FIXTURE = join(__dirname, '..', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
const REPO_RELATIVE_FIXTURE = relative(process.cwd(), TS_FIXTURE).split('\\').join('/');
const PKG_VERSION = (
  JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }
).version;
const CHECK = ['--test', TS_FIXTURE, '--type', 'UNIT'];
const COMMON_ARGS = ['--test', 'sample.test.ts', '--type', 'UNIT'];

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

function json(): Record<string, any> {
  return JSON.parse(stdout) as Record<string, any>;
}

/** A workspace outside the repo: a copy of the TS fixture plus optional files. */
function workspace(extra: { gitignore?: string; config?: string } = {}): string {
  const dir = tmpDir('ct-baseline-ws-');
  copyFileSync(TS_FIXTURE, join(dir, 'sample.test.ts'));
  if (extra.gitignore !== undefined) writeFileSync(join(dir, '.gitignore'), extra.gitignore, 'utf8');
  if (extra.config !== undefined) writeFileSync(join(dir, 'checktest.config.json'), extra.config, 'utf8');
  return dir;
}

function withCwd<T>(dir: string, fn: () => T): T {
  const previous = process.cwd();
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(previous);
  }
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(current, entry.name), rel);
      else out.push(rel);
    }
  };
  walk(dir, '');
  return out.sort();
}

describe('baseline CLI — usage, help, rejected flags', () => {
  it('no subcommand → exit 1 with usage on stderr', () => {
    expect(main(['baseline'])).toBe(1);
    expect(stderr).toContain('missing baseline subcommand');
    expect(stderr).toContain('Usage: checktest baseline create');
  });

  it('unknown subcommand → exit 1', () => {
    expect(main(['baseline', 'bogus'])).toBe(1);
    expect(stderr).toContain("unknown baseline subcommand 'bogus'");
  });

  it('baseline --help → exit 0 with the baseline usage', () => {
    expect(main(['baseline', '--help'])).toBe(0);
    expect(stdout).toContain('Usage: checktest baseline create');
    expect(stdout).toContain('--baseline <path>');
  });

  it('baseline --version → exit 0 with the CLI version', () => {
    expect(main(['baseline', '--version'])).toBe(0);
    expect(stdout.trim()).toBe(PKG_VERSION);
  });

  it('baseline create --help → exit 0 with the baseline usage', () => {
    expect(main(['baseline', 'create', '--help'])).toBe(0);
    expect(stdout).toContain('Usage: checktest baseline create');
    expect(stdout).toContain('checktest baseline update');
  });

  it('create/update/compare without --test → exit 1 (given a valid baseline for update/compare)', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');

    expect(main(['baseline', 'create'])).toBe(1);
    expect(stderr).toContain('--test <path> is required');
    stderr = '';
    expect(main(['baseline', 'create', '--baseline', target])).toBe(1);
    expect(stderr).toContain('--test <path> is required');
    expect(existsSync(target)).toBe(false);

    writeFileSync(target, `${JSON.stringify(validBaseline(), null, 2)}\n`, 'utf8');
    stderr = '';
    expect(main(['baseline', 'update', '--baseline', target])).toBe(1);
    expect(stderr).toContain('--test <path> is required');
    stderr = '';
    expect(main(['baseline', 'compare', '--baseline', target])).toBe(1);
    expect(stderr).toContain('--test <path> is required');
  });

  it('compare/update against a missing default baseline fail with exit 2 before --test validation', () => {
    const dir = tmpDir();
    const missing = join(dir, 'absent.json');
    stderr = '';
    expect(main(['baseline', 'compare', '--baseline', missing])).toBe(2);
    expect(stderr).toContain('baseline not found');
    stderr = '';
    expect(main(['baseline', 'update', '--baseline', missing])).toBe(2);
    expect(stderr).toContain('baseline not found');
  });

  it('missing value for --baseline or --repository-id → exit 1', () => {
    expect(main(['baseline', 'validate', '--baseline'])).toBe(1);
    expect(stderr).toContain("missing value for '--baseline'");
    stderr = '';
    expect(main(['baseline', 'create', ...CHECK, '--repository-id'])).toBe(1);
    expect(stderr).toContain("missing value for '--repository-id'");
  });

  it('--repository-id is rejected for validate (exit 1)', () => {
    expect(main(['baseline', 'validate', '--repository-id', 'x'])).toBe(1);
    expect(stderr).toContain("'--repository-id' is not supported for baseline validate");
  });

  it('validate rejects positional arguments (exit 1)', () => {
    expect(main(['baseline', 'validate', 'stray'])).toBe(1);
    expect(stderr).toContain("unexpected argument 'stray' for baseline validate");
  });

  it('--format and --provenance are rejected for baseline commands (exit 1)', () => {
    const dir = tmpDir();
    expect(main(['baseline', 'create', ...CHECK, '--format', 'sarif', '--baseline', join(dir, 'b.json')])).toBe(1);
    expect(stderr).toContain("'--format' is not supported by baseline commands");
    stderr = '';
    expect(
      main(['baseline', 'create', ...CHECK, '--provenance', join(dir, 'p.json'), '--baseline', join(dir, 'b.json')]),
    ).toBe(1);
    expect(stderr).toContain("'--provenance' is not supported by baseline commands");
    expect(existsSync(join(dir, 'b.json'))).toBe(false);
  });

  it('unknown check-style argument passes through to the check parser → exit 1', () => {
    const dir = tmpDir();
    expect(main(['baseline', 'create', ...CHECK, '--bogus', 'value', '--baseline', join(dir, 'b.json')])).toBe(1);
    expect(stderr).toContain("unknown argument '--bogus'");
  });
});

describe('baseline create', () => {
  it('creates a valid baseline at an explicit --baseline path (absolute --test path) with --json payload', () => {
    const dir = tmpDir();
    const target = join(dir, 'nested', 'baseline.json');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--json'])).toBe(0);
    expect(stderr).toBe('');
    expect(json()).toEqual({
      kind: 'baseline',
      schemaVersion: '0.6',
      operation: 'create',
      status: 'created',
      baselinePath: target,
      baselineFormatVersion: 1,
      checktestVersion: PKG_VERSION,
      reportSchemaVersion: '0.6',
      completeness: 'COMPLETE',
      ruleCount: 1,
      findingCount: 1,
    });

    const text = readFileSync(target, 'utf8');
    expect(validateBaselineText(text)).toEqual([]);
    const baseline = JSON.parse(text) as Record<string, any>;
    // The absolute --test path is normalized to a repo-relative POSIX path.
    expect(baseline.scope.files).toEqual([REPO_RELATIVE_FIXTURE]);
    expect(text).not.toContain(process.cwd());
  });

  it('human output names the operation, path, status, format, rules, findings, completeness', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(0);
    expect(stdout).toContain('checktest baseline create');
    expect(stdout).toContain(`Baseline: ${target}`);
    expect(stdout).toContain('Status: created');
    expect(stdout).toContain('Format: v1 (report schema 0.6)');
    expect(stdout).toContain('Rules: 1');
    expect(stdout).toContain('Findings: 1');
    expect(stdout).toContain('Completeness: COMPLETE');
  });

  it('records --repository-id in the baseline repository.id', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--repository-id', 'example/repo'])).toBe(0);
    const baseline = JSON.parse(readFileSync(target, 'utf8')) as Record<string, any>;
    expect(baseline.repository).toEqual({ id: 'example/repo' });
  });

  it('defaults to .checktest/baseline.json under the working directory', () => {
    const dir = workspace();
    const code = withCwd(dir, () =>
      main(['baseline', 'create', '--test', 'sample.test.ts', '--type', 'UNIT', '--json']),
    );
    expect(code).toBe(0);
    expect(json().baselinePath).toBe('.checktest/baseline.json');
    const target = join(dir, '.checktest', 'baseline.json');
    expect(existsSync(target)).toBe(true);
    const baseline = JSON.parse(readFileSync(target, 'utf8')) as Record<string, any>;
    expect(baseline.scope.files).toEqual(['sample.test.ts']);
    expect(validateBaselineText(readFileSync(target, 'utf8'))).toEqual([]);
  });

  it('refuses to overwrite an existing target and leaves it byte-identical (exit 2)', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    const sentinel = 'sentinel: not a baseline\n';
    writeFileSync(target, sentinel, 'utf8');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('already exists');
    expect(stderr).toContain('baseline update');
    expect(readFileSync(target, 'utf8')).toBe(sentinel);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('works with an explicit --config file (override recorded in config.summary.overrides)', () => {
    const dir = tmpDir();
    const configPath = join(dir, 'cfg.json');
    writeFileSync(configPath, '{"rules":{"CT-INT-001":{"severity":"warning"}}}\n', 'utf8');
    const target = join(dir, 'baseline.json');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--config', configPath])).toBe(0);
    const baseline = JSON.parse(readFileSync(target, 'utf8')) as Record<string, any>;
    expect(baseline.config.summary.overrides).toEqual({ 'CT-INT-001': { severity: 'warning' } });
  });

  it('an explicit --config that disables the rule fails with exit 1 and writes nothing', () => {
    const dir = tmpDir();
    const configPath = join(dir, 'off.json');
    writeFileSync(configPath, '{"rules":{"CT-INT-001":{"enabled":false}}}\n', 'utf8');
    const target = join(dir, 'baseline.json');

    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--config', configPath])).toBe(1);
    expect(stderr).toContain("rule 'CT-INT-001' is disabled by config");
    expect(existsSync(target)).toBe(false);
  });

  it('does NOT discover an implicit checktest.config.json (explicit --config only)', () => {
    const dir = workspace({ config: '{"rules":{"CT-INT-001":{"enabled":false}}}\n' });

    // Without --config the implicit manifest is ignored: create succeeds with CT-INT-001.
    const code = withCwd(dir, () => main(['baseline', 'create', '--test', 'sample.test.ts', '--type', 'UNIT']));
    expect(code).toBe(0);
    const baseline = JSON.parse(readFileSync(join(dir, '.checktest', 'baseline.json'), 'utf8')) as Record<string, any>;
    expect(baseline.rules.map((rule: { id: string }) => rule.id)).toEqual(['CT-INT-001']);

    // With --config the same file applies: the disabled rule fails the run.
    const dir2 = workspace({ config: '{"rules":{"CT-INT-001":{"enabled":false}}}\n' });
    const code2 = withCwd(dir2, () =>
      main(['baseline', 'create', '--test', 'sample.test.ts', '--type', 'UNIT', '--config', 'checktest.config.json']),
    );
    expect(code2).toBe(1);
    expect(stderr).toContain("rule 'CT-INT-001' is disabled by config");
    expect(existsSync(join(dir2, '.checktest', 'baseline.json'))).toBe(false);
  });

  it('a write failure (read-only target directory) exits 2 with a clear error and writes nothing', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    chmodSync(dir, 0o500);
    try {
      expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(2);
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(stderr).toContain(`could not write baseline '${target}'`);
    expect(existsSync(target)).toBe(false);
  });
});

describe('baseline validate', () => {
  function createdBaseline(): string {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(0);
    stdout = '';
    stderr = '';
    return target;
  }

  it('valid baseline → exit 0 with JSON payload', () => {
    const target = createdBaseline();
    expect(main(['baseline', 'validate', '--baseline', target, '--json'])).toBe(0);
    expect(json()).toEqual({
      kind: 'baseline',
      schemaVersion: '0.6',
      operation: 'validate',
      status: 'valid',
      baselinePath: target,
      baselineFormatVersion: 1,
      checktestVersion: PKG_VERSION,
      reportSchemaVersion: '0.6',
      findingCount: 1,
    });
  });

  it('valid baseline → exit 0 human output', () => {
    const target = createdBaseline();
    expect(main(['baseline', 'validate', '--baseline', target])).toBe(0);
    expect(stdout).toContain('checktest baseline validate');
    expect(stdout).toContain('Status: valid');
    expect(stdout).toContain('Format: v1 (report schema 0.6)');
    expect(stdout).toContain('Findings: 1');
  });

  it('missing baseline → exit 2, explicit error, nothing created', () => {
    const dir = tmpDir();
    const target = join(dir, 'nested', 'missing.json');

    expect(main(['baseline', 'validate', '--baseline', target])).toBe(2);
    expect(stderr).toContain(`baseline not found at '${target}'`);
    expect(existsSync(join(dir, 'nested'))).toBe(false);
  });

  it('malformed JSON → exit 2 with malformed-JSON error; file byte-identical', () => {
    const dir = tmpDir();
    const target = join(dir, 'bad.json');
    writeFileSync(target, '{not json', 'utf8');

    expect(main(['baseline', 'validate', '--baseline', target])).toBe(2);
    expect(stderr).toContain('malformed JSON');
    expect(readFileSync(target, 'utf8')).toBe('{not json');
  });

  it('unsupported baselineFormatVersion → exit 2; file byte-identical', () => {
    const dir = tmpDir();
    const target = join(dir, 'v2.json');
    writeFileSync(target, '{"baselineFormatVersion":2}', 'utf8');

    expect(main(['baseline', 'validate', '--baseline', target])).toBe(2);
    expect(stderr).toContain('unsupported baselineFormatVersion 2');
    expect(readFileSync(target, 'utf8')).toBe('{"baselineFormatVersion":2}');
  });

  it('schema-invalid content (non-portable path / secret) → exit 2; file byte-identical', () => {
    const dir = tmpDir();
    const doc = validBaseline() as unknown as Record<string, any>;
    doc.scope.files = ['/Users/someone/repo/tests/a.test.ts'];
    doc.limitations = [{ kind: 'partial', detail: 'token=supersecretvalue' }];
    const target = join(dir, 'invalid.json');
    const text = JSON.stringify(doc);
    writeFileSync(target, text, 'utf8');

    expect(main(['baseline', 'validate', '--baseline', target])).toBe(2);
    expect(stderr).toContain('invalid baseline');
    expect(stderr).toContain('secret-like content');
    expect(stderr).toContain('repo-relative');
    expect(readFileSync(target, 'utf8')).toBe(text);
  });

  it('is strictly read-only: bytes and mtime unchanged after validation', () => {
    const target = createdBaseline();
    const before = readFileSync(target, 'utf8');
    const mtimeBefore = statSync(target).mtimeMs;

    expect(main(['baseline', 'validate', '--baseline', target])).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(statSync(target).mtimeMs).toBe(mtimeBefore);
  });
});

describe('baseline compare', () => {
  function createdBaseline(): string {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(0);
    stdout = '';
    stderr = '';
    return target;
  }

  it('valid baseline + identical current run → exit 0, PARTIAL with persistent finding (unknown repo id never resolves)', () => {
    const target = createdBaseline();
    const before = readFileSync(target, 'utf8');

    expect(main(['baseline', 'compare', ...CHECK, '--baseline', target, '--json'])).toBe(0);
    const payload = json();
    expect(payload).toMatchObject({
      kind: 'baseline',
      schemaVersion: '0.6',
      operation: 'compare',
      status: 'PARTIAL',
      baselinePath: target,
      baseline: {
        baselineFormatVersion: 1,
        checktestVersion: PKG_VERSION,
        reportSchemaVersion: '0.6',
        completeness: 'COMPLETE',
        findingCount: 1,
      },
      current: {
        checktestVersion: PKG_VERSION,
        reportSchemaVersion: '0.6',
        completeness: 'COMPLETE',
        findingCount: 1,
      },
      counts: {
        new: 0,
        resolved: 0,
        persistent: 1,
        changed: 0,
        newly_indeterminate: 0,
        newly_applicable: 0,
        no_longer_applicable: 0,
        unmatched_ambiguous: 0,
        not_comparable: 0,
      },
    });
    expect(payload.entries).toHaveLength(1);
    expect(payload.entries[0]).toMatchObject({ category: 'persistent', ruleId: 'CT-INT-001', outcomeAfter: 'PASS' });
    expect(payload.comparability.inputs).toHaveLength(8);
    expect(payload.comparability.partialReasons).toContain('REPOSITORY_IDENTITY_UNKNOWN');
    // compare is read-only: the baseline stays byte-identical.
    expect(readFileSync(target, 'utf8')).toBe(before);
  });

  it('--repository-id on create and compare → COMPARABLE identical run', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--repository-id', 'example/repo'])).toBe(0);
    stdout = '';

    expect(
      main(['baseline', 'compare', ...CHECK, '--baseline', target, '--repository-id', 'example/repo', '--json']),
    ).toBe(0);
    const payload = json();
    expect(payload.status).toBe('COMPARABLE');
    expect(payload.counts).toEqual({
      new: 0,
      resolved: 0,
      persistent: 1,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 0,
    });
  });

  it('different --repository-id → NOT_COMPARABLE with no forced delta', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target, '--repository-id', 'example/repo'])).toBe(0);
    stdout = '';

    expect(
      main(['baseline', 'compare', ...CHECK, '--baseline', target, '--repository-id', 'example/other', '--json']),
    ).toBe(0);
    const payload = json();
    expect(payload.status).toBe('NOT_COMPARABLE');
    expect(payload.counts).toEqual({
      new: 0,
      resolved: 0,
      persistent: 0,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 1,
    });
    expect(payload.entries).toEqual([
      expect.objectContaining({ category: 'not_comparable', reasonCode: 'REPOSITORY_IDENTITY_MISMATCH' }),
    ]);
    expect(payload.comparability.blockingReasons).toEqual(['REPOSITORY_IDENTITY_MISMATCH']);
  });

  it('human output states the comparison status, counts, and per-finding reason', () => {
    const target = createdBaseline();
    expect(main(['baseline', 'compare', ...CHECK, '--baseline', target])).toBe(0);
    expect(stdout).toContain('checktest baseline compare');
    expect(stdout).toContain('Comparison: PARTIAL');
    expect(stdout).toContain('Persistent findings:');
    expect(stdout).toContain('CT-INT-001');
    expect(stdout).toContain('Reason:');
  });

  it('missing baseline → exit 2 before running the current analysis', () => {
    const dir = tmpDir();
    const target = join(dir, 'missing.json');

    expect(main(['baseline', 'compare', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('baseline not found');
    expect(stdout).toBe('');
    expect(existsSync(target)).toBe(false);
  });

  it('malformed/invalid baseline → exit 2; baseline byte-identical', () => {
    const dir = tmpDir();
    const target = join(dir, 'invalid.json');
    const text = JSON.stringify({ baselineFormatVersion: 7 });
    writeFileSync(target, text, 'utf8');

    expect(main(['baseline', 'compare', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('unsupported baselineFormatVersion 7');
    expect(stdout).toBe('');
    expect(readFileSync(target, 'utf8')).toBe(text);
  });
});

describe('baseline update', () => {
  it('replaces an existing valid baseline atomically (status: updated) and records --repository-id', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(0);
    const before = readFileSync(target, 'utf8');
    stdout = '';
    stderr = '';

    expect(
      main(['baseline', 'update', ...CHECK, '--baseline', target, '--repository-id', 'example/updated', '--json']),
    ).toBe(0);
    expect(json().status).toBe('updated');
    expect(json().operation).toBe('update');

    const after = readFileSync(target, 'utf8');
    expect(after).not.toBe(before);
    const baseline = JSON.parse(after) as Record<string, any>;
    expect(baseline.repository).toEqual({ id: 'example/updated' });
    expect(validateBaselineText(after)).toEqual([]);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('refuses a missing target (update never creates a baseline) → exit 2', () => {
    const dir = tmpDir();
    const target = join(dir, 'missing.json');

    expect(main(['baseline', 'update', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('baseline not found');
    expect(existsSync(target)).toBe(false);
  });

  it('rejects an invalid existing baseline without modifying it → exit 2', () => {
    const dir = tmpDir();
    const target = join(dir, 'invalid.json');
    const text = JSON.stringify({ baselineFormatVersion: 2 });
    writeFileSync(target, text, 'utf8');

    expect(main(['baseline', 'update', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('unsupported baselineFormatVersion 2');
    expect(readFileSync(target, 'utf8')).toBe(text);
  });

  it('rejects a malformed existing baseline without modifying it → exit 2', () => {
    const dir = tmpDir();
    const target = join(dir, 'broken.json');
    writeFileSync(target, '{broken', 'utf8');

    expect(main(['baseline', 'update', ...CHECK, '--baseline', target])).toBe(2);
    expect(stderr).toContain('malformed JSON');
    expect(readFileSync(target, 'utf8')).toBe('{broken');
  });

  it('a write failure preserves the prior baseline byte-identical → exit 2', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(main(['baseline', 'create', ...CHECK, '--baseline', target])).toBe(0);
    const before = readFileSync(target, 'utf8');
    stdout = '';
    stderr = '';

    chmodSync(dir, 0o500);
    let code: number;
    try {
      code = main(['baseline', 'update', ...CHECK, '--baseline', target, '--repository-id', 'example/updated']);
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(code).toBe(2);
    expect(stderr).toContain(`could not write baseline '${target}'`);
    expect(readFileSync(target, 'utf8')).toBe(before);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });
});

describe('baseline commands — no .gitignore edits and no run-log side effects', () => {
  it('create/validate/compare/update leave .gitignore byte-identical and write no run logs', () => {
    const dir = workspace({ gitignore: 'node_modules/\n# keep me\n' });
    const gitignoreBefore = readFileSync(join(dir, '.gitignore'), 'utf8');

    const run = (args: string[]): number => withCwd(dir, () => main(args));
    expect(run(['baseline', 'create', ...COMMON_ARGS])).toBe(0);
    expect(filesUnder(dir)).toEqual(['.checktest/baseline.json', '.gitignore', 'sample.test.ts']);

    expect(run(['baseline', 'validate'])).toBe(0);
    expect(run(['baseline', 'compare', ...COMMON_ARGS])).toBe(0);
    expect(run(['baseline', 'update', ...COMMON_ARGS, '--repository-id', 'example/repo'])).toBe(0);

    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe(gitignoreBefore);
    // Only the baseline lives under .checktest/ — no runs/, no index.jsonl.
    expect(filesUnder(dir)).toEqual(['.checktest/baseline.json', '.gitignore', 'sample.test.ts']);
    expect(existsSync(join(dir, '.checktest', 'runs'))).toBe(false);
    expect(existsSync(join(dir, '.checktest', 'index.jsonl'))).toBe(false);
  });

  it('never creates a .gitignore when the workspace has none', () => {
    const dir = workspace();
    const run = (args: string[]): number => withCwd(dir, () => main(args));

    expect(run(['baseline', 'create', '--test', 'sample.test.ts', '--type', 'UNIT'])).toBe(0);
    expect(existsSync(join(dir, '.gitignore'))).toBe(false);
    expect(filesUnder(dir)).toEqual(['.checktest/baseline.json', 'sample.test.ts']);
  });

  it('validate/compare from a clean cwd create no .checktest directory or files', () => {
    const dir = workspace({ gitignore: 'node_modules/\n' });
    const other = tmpDir();
    const target = join(other, 'baseline.json');
    writeFileSync(target, `${JSON.stringify(validBaseline(), null, 2)}\n`, 'utf8');
    mkdirSync(join(other, 'evidence'), { recursive: true });

    const run = (args: string[]): number => withCwd(dir, () => main(args));
    expect(run(['baseline', 'validate', '--baseline', target])).toBe(0);
    expect(run(['baseline', 'compare', ...COMMON_ARGS, '--baseline', target])).toBe(0);

    expect(existsSync(join(dir, '.checktest'))).toBe(false);
    expect(readFileSync(join(dir, '.gitignore'), 'utf8')).toBe('node_modules/\n');
    expect(filesUnder(dir)).toEqual(['.gitignore', 'sample.test.ts']);
  });
});
