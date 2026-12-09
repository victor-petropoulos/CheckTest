/**
 * Plan D task 8 (follow-up) — CF-PROOF execution-proof tests at the CLI level.
 *
 * The conformance adapter harness (tests/conformance/harness.ts) cannot reach the
 * provider-layer execution-proof pipeline (src/providers/coverage.ts::
 * applyCoverageReport / executionProofRecord) nor the Python adapter's end-to-end
 * proof (src/adapters/python/collector.ts), so the proof verdicts are pinned
 * here, by spawning the real `check` CLI against self-contained temp fixtures.
 *
 * Determinism / offline:
 *  - Each case gets its own mkdtemp dir and its own `git init` + empty commit.
 *    `git rev-parse HEAD` is what src/cli.ts::detectAnalyzedRevision() resolves
 *    (falling back to 'unknown' outside a repo). The CLI is spawned with
 *    cwd=<case dir> so that call sees the case's own HEAD, giving a concrete,
 *    reproducible analyzed revision.
 *  - "Valid" proofs pass a revision that MATCHES that HEAD (tier-1 admissible);
 *    "stale" proofs pass a revision that does NOT (tier-2/3, not admissible).
 *  - No network: only `git init` / `git commit --allow-empty` / `git rev-parse`,
 *    all local. GIT_CONFIG_GLOBAL/SYSTEM are nullified so the ambient user's git
 *    config (hooks, signing) cannot perturb the SHA.
 *
 * Pinned verdicts (CT-INT-003 @ --type UNIT):
 *  TS  1 valid non-empty for-of + fresh proof        -> PASS
 *  TS  2 stale proof (--source-revision deadbeef)    -> INDETERMINATE
 *  TS  3 kill-switch (execution_proof:false) + valid -> FAIL (legacy)
 *  TS  4 empty-collection loop + valid proof         -> FAIL (Q3 vacuous)
 *  TS  5 forEach callback + valid proof              -> FAIL (callback not candidate)
 *  TS  6 no proof flags                              -> FAIL (no execution_proof record)
 *  PY  7 valid scoped proof (artifact rev == HEAD)   -> PASS
 *  PY  8 stale proof (artifact rev != HEAD)          -> INDETERMINATE
 *  PY  9 no proof                                    -> FAIL (UA parity landed)
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const TSX = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const CLI = join(REPO_ROOT, 'src', 'cli.ts');

/* ---- fixture source bodies (copied approach, not the scratch files) ---- */
const TS_LOOP = `import { it, expect } from 'vitest';

it('for-of over non-empty literal', () => {
  for (const x of [1, 2, 3]) {
    expect(x).toBeGreaterThan(0);
  }
});
`;
const TS_EMPTY = `import { it, expect } from 'vitest';

it('for-of over empty literal', () => {
  for (const x of []) {
    expect(x).toBeGreaterThan(0);
  }
});
`;
const TS_EACH = `import { it, expect } from 'vitest';

it('forEach callback', () => {
  [1, 2, 3].forEach((x) => expect(x).toBeGreaterThan(0));
});
`;
const PY_LOOP = `def test_loop_non_empty():
    for x in [1, 2, 3]:
        assert x > 0
`;

/* ---- case scaffolding ---- */
interface Case {
  dir: string;
  head: string;
  tsPath?: string;
  pyPath?: string;
  covPath: string;
  cleanup: () => void;
}

function git(dir: string, args: string[]) {
  return spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  });
}

/** git init + one empty commit; returns the resulting HEAD sha. */
function initRepo(dir: string): string {
  git(dir, ['init', '-q']);
  git(dir, [
    '-c',
    'user.name=checktest',
    '-c',
    'user.email=checktest@example.com',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  ]);
  const head = git(dir, ['rev-parse', 'HEAD']);
  if (head.status !== 0) throw new Error(`git rev-parse HEAD failed: ${head.stderr}`);
  return head.stdout.trim();
}

function makeCase(opts: {
  tsContent?: string;
  tsFile?: string;
  pyContent?: string;
  pyFile?: string;
  covName?: string;
}): Case {
  const dir = mkdtempSync(join(tmpdir(), 'ct-d-proof-'));
  let tsPath: string | undefined;
  let pyPath: string | undefined;
  if (opts.tsContent !== undefined) {
    tsPath = join(dir, opts.tsFile ?? 'sample.ts');
    writeFileSync(tsPath, opts.tsContent, 'utf8');
  }
  if (opts.pyContent !== undefined) {
    pyPath = join(dir, opts.pyFile ?? 'sample.py');
    writeFileSync(pyPath, opts.pyContent, 'utf8');
  }
  const head = initRepo(dir);
  const covPath = join(dir, opts.covName ?? 'coverage.json');
  return {
    dir,
    head,
    tsPath,
    pyPath,
    covPath,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function writeCoverage(covPath: string, obj: unknown): void {
  writeFileSync(covPath, JSON.stringify(obj), 'utf8');
}

/** Spawn the real check CLI with cwd=<case dir> so git rev-parse sees that dir. */
function runCheck(args: string[], cwd: string): { code: number; json: unknown; stdout: string; stderr: string } {
  const r = spawnSync(TSX, [CLI, ...args], { cwd, encoding: 'utf8' });
  const stdout = r.stdout ?? '';
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    const start = stdout.indexOf('{');
    const end = stdout.lastIndexOf('}');
    json = JSON.parse(stdout.slice(start, end + 1));
  }
  return { code: r.status ?? -1, json, stdout, stderr: r.stderr ?? '' };
}

function int003(json: unknown): { result: string; reason: string } {
  const doc = json as { ruleResults?: Array<{ rule_id?: string; result?: string; reason?: string }> };
  const entry = (doc.ruleResults ?? []).find((x) => x?.rule_id === 'CT-INT-003');
  if (entry === undefined) {
    throw new Error(`CT-INT-003 not present in ruleResults: ${JSON.stringify(doc)}`);
  }
  return { result: entry.result ?? '', reason: entry.reason ?? '' };
}

const BASE = ['check', '--type', 'UNIT', '--rule', 'CT-INT-003'];

describe('CF-PROOF CLI execution-proof (typescript)', () => {
  it('1. valid proof, non-empty for-of loop -> PASS', () => {
    const c = makeCase({ tsContent: TS_LOOP });
    writeCoverage(c.covPath, { covered: { [c.tsPath!]: Array(40).fill(1) } });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.tsPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.tsPath}=${c.tsPath}`,
        '--per-test-run',
        '--per-declaration-coverage',
        '--source-revision',
        c.head,
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('PASS');
    expect(v.reason).toContain('established by execution_proof');
    expect(r.stdout).toContain('execution_proof');
    c.cleanup();
  });

  it('2. stale proof (--source-revision deadbeef) -> INDETERMINATE', () => {
    const c = makeCase({ tsContent: TS_LOOP });
    writeCoverage(c.covPath, { covered: { [c.tsPath!]: Array(40).fill(1) } });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.tsPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.tsPath}=${c.tsPath}`,
        '--per-test-run',
        '--per-declaration-coverage',
        '--source-revision',
        'deadbeef',
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('INDETERMINATE');
    expect(v.reason).toContain('not admissible');
    expect(r.stdout).toContain('execution_proof');
    c.cleanup();
  });

  it('3. kill-switch (execution_proof:false) + valid proof -> legacy FAIL', () => {
    const c = makeCase({ tsContent: TS_LOOP });
    writeCoverage(c.covPath, { covered: { [c.tsPath!]: Array(40).fill(1) } });
    const cfgPath = join(c.dir, 'config-off.json');
    writeFileSync(cfgPath, JSON.stringify({ rules: { 'CT-INT-003': { execution_proof: false } } }), 'utf8');
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.tsPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.tsPath}=${c.tsPath}`,
        '--per-test-run',
        '--per-declaration-coverage',
        '--source-revision',
        c.head,
        '--config',
        cfgPath,
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('4. empty-collection loop + valid proof -> FAIL (vacuous)', () => {
    const c = makeCase({ tsContent: TS_EMPTY });
    writeCoverage(c.covPath, { covered: { [c.tsPath!]: Array(40).fill(1) } });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.tsPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.tsPath}=${c.tsPath}`,
        '--per-test-run',
        '--per-declaration-coverage',
        '--source-revision',
        c.head,
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('5. forEach callback + valid proof -> FAIL (callback not a candidate)', () => {
    const c = makeCase({ tsContent: TS_EACH });
    writeCoverage(c.covPath, { covered: { [c.tsPath!]: Array(40).fill(1) } });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.tsPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.tsPath}=${c.tsPath}`,
        '--per-test-run',
        '--per-declaration-coverage',
        '--source-revision',
        c.head,
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('6. no proof flags -> legacy FAIL, no execution_proof record', () => {
    const c = makeCase({ tsContent: TS_LOOP });
    const r = runCheck([...BASE, '--test', c.tsPath!], c.dir);
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    expect(r.stdout).not.toContain('execution_proof');
    c.cleanup();
  });
});

describe('CF-PROOF CLI execution-proof (python)', () => {
  it('7. valid scoped proof (artifact source_revision == HEAD) -> PASS', () => {
    const c = makeCase({ pyContent: PY_LOOP });
    writeCoverage(c.covPath, { files: { [c.pyPath!]: { executed_lines: [2, 3, 4] } }, source_revision: c.head });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.pyPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.pyPath}=${c.pyPath}`,
        '--per-test-run',
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('PASS');
    expect(r.stdout).toContain('execution_proof');
    c.cleanup();
  });

  it('8. stale proof (artifact source_revision != HEAD) -> INDETERMINATE', () => {
    const c = makeCase({ pyContent: PY_LOOP });
    writeCoverage(c.covPath, { files: { [c.pyPath!]: { executed_lines: [2, 3, 4] } }, source_revision: 'rev1' });
    const r = runCheck(
      [
        ...BASE,
        '--test',
        c.pyPath!,
        '--coverage-report',
        c.covPath,
        '--coverage-map',
        `${c.pyPath}=${c.pyPath}`,
        '--per-test-run',
        '--source-revision',
        'deadbeef',
      ],
      c.dir,
    );
    const v = int003(r.json);
    expect(v.result).toBe('INDETERMINATE');
    expect(v.reason).toMatch(/not admissible|stale/i);
    c.cleanup();
  });

  it('9. no proof -> FAIL (UA parity landed)', () => {
    const c = makeCase({ pyContent: PY_LOOP });
    const r = runCheck([...BASE, '--test', c.pyPath!], c.dir);
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });
});
