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
 *
 * F0.3 attribution-boundary regressions (roadmap-v24-revision task 3, 2026-12-09;
 * limitations.md:732-734, values pinned from the 2026-12-09 CLI probes):
 *  TS 10 multi-decl FRESH proof (tier-2 UNKNOWN)     -> INDETERMINATE x2 scopes
 *  TS 11 multi-decl STALE proof (tier-3 UNKNOWN)     -> INDETERMINATE x2 scopes
 *  TS 12 forEach callback + valid tier-1 proof       -> FAIL (REASON_CALLBACK)
 *  PY 13 comprehension in-loop assertion             -> FAIL (nested block)
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const TSX = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const CLI = join(REPO_ROOT, 'src', 'cli', 'index.ts');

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
/* F0.3 task 3 — multi-declaration fixture. Tier-1 attestation requires a single
 * declaration (src/providers/coverage.ts singleDecl gate), so two `it` blocks
 * degrade the scoped execution proof to tier-2/3 UNKNOWN (limitations.md:734). */
const TS_MULTI = `import { it, expect } from 'vitest';

it('first loop', () => {
  for (const x of [1, 2, 3]) {
    expect(x).toBeGreaterThan(0);
  }
});

it('second loop', () => {
  for (const y of [4, 5, 6]) {
    expect(y).toBeGreaterThan(0);
  }
});
`;
/* F0.3 task 3 — comprehension fixture (limitations.md:733 / supported-syntax.md:119:
 * trip count not observable through comprehension syntax; the in-comprehension
 * assertion stays unestablished). Shape mirrors the plan-D parity repro
 * (.opencode/scratch/plan-d-unestablished-loop-proof/repro/py-loop.test.py). */
const PY_COMP = `def test_comprehension():
    [self.assertEqual(x, x) for x in [1, 2, 3]]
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

interface Int003Entry {
  result: string;
  reason: string;
  availability?: string;
  provenance?: string;
  completeness?: string;
  evidence_refs?: string[];
}

/** All CT-INT-003 entries — multi-scope reports carry one entry per scope (F0.3 task 3). */
function int003All(json: unknown): Int003Entry[] {
  const doc = json as { ruleResults?: Array<Record<string, any>> };
  return (doc.ruleResults ?? [])
    .filter((x) => x?.rule_id === 'CT-INT-003')
    .map((x) => ({
      result: x.result ?? '',
      reason: x.reason ?? '',
      availability: x.availability,
      provenance: x.provenance,
      completeness: x.completeness,
      evidence_refs: x.evidence_refs,
    }));
}

/**
 * Provenance contract §3: resolve every finding evidence_ref by exact
 * evidence_id match within the report's testResults evidence maps. Throws when
 * a ref resolves to anything other than exactly one record (dangling or
 * duplicate id is a report integrity error).
 */
function resolveEvidenceRefs(json: unknown, finding: { evidence_refs?: string[] }): Array<Record<string, any>> {
  const doc = json as { testResults?: Array<{ evidence?: Record<string, Record<string, any>> }> };
  const records = (doc.testResults ?? []).flatMap((t) => Object.values(t.evidence ?? {}));
  return (finding.evidence_refs ?? []).map((id) => {
    const matches = records.filter((record) => record.evidence_id === id);
    if (matches.length !== 1) throw new Error(`evidence_ref ${id} resolved ${matches.length} times`);
    return matches[0];
  });
}

/** Per-scope execution_proof wire records from the testResults view (F0.3 task 3). */
function scopeProofs(json: unknown): Array<{ sourceTier?: string; availability?: string; value?: unknown }> {
  const doc = json as { testResults?: Array<{ evidence?: Record<string, Record<string, unknown>> }> };
  return (doc.testResults ?? []).map((t) => {
    const p = t.evidence?.execution_proof;
    return p === undefined
      ? {}
      : {
          sourceTier: p.source_tier as string | undefined,
          availability: p.availability as string | undefined,
          value: p.value,
        };
  });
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

  // ---- F0.3 task 3: attribution-boundary regressions (limitations.md:732-734) ----

  it('10. multi-declaration FRESH proof degrades to tier-2 UNKNOWN -> INDETERMINATE x2 (limitations.md:734)', () => {
    const c = makeCase({ tsContent: TS_MULTI });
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
    const doc = r.json as { analysisStatus?: string; evaluationStatus?: string; completeness?: string };
    expect(doc.analysisStatus).toBe('SUCCESS');
    expect(doc.evaluationStatus).toBe('EVALUATED');
    expect(doc.completeness).toBe('COMPLETE');
    const entries = int003All(r.json);
    expect(entries).toHaveLength(2); // one scope per `it` block
    for (const e of entries) {
      expect(e.result).toBe('INDETERMINATE');
      // C2c (provenance contract §2.8): the referenced records disagree on
      // availability (assertion_count UNKNOWN vs unestablished_assertion KNOWN),
      // so finding-level availability AND provenance are omitted — never
      // first-record-wins. Per-record values resolve through evidence_refs.
      expect(e.availability).toBeUndefined();
      expect(e.provenance).toBeUndefined();
      expect(e.completeness).toBe('COMPLETE');
      expect(e.reason).toContain('not admissible');
      expect(e.reason).toContain('run-scoped file-level coverage, not per-test-causal');
      expect(e.evidence_refs?.length).toBeGreaterThan(0);
      const refs = resolveEvidenceRefs(r.json, e);
      expect(refs).toHaveLength(e.evidence_refs!.length);
      expect(refs.map((record) => record.availability)).toEqual(expect.arrayContaining(['UNKNOWN', 'KNOWN']));
    }
    const proofs = scopeProofs(r.json);
    expect(proofs).toHaveLength(2);
    for (const p of proofs) {
      expect(p.sourceTier).toBe('tier2');
      expect(p.availability).toBe('UNKNOWN');
      expect(p.value).toBeNull(); // ADR-048 §4: UNKNOWN proof carries no numeric value
    }
    c.cleanup();
  });

  it('11. multi-declaration STALE proof degrades to tier-3 UNKNOWN -> INDETERMINATE x2 (limitations.md:734)', () => {
    const c = makeCase({ tsContent: TS_MULTI });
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
    const doc = r.json as { analysisStatus?: string; evaluationStatus?: string; completeness?: string };
    expect(doc.analysisStatus).toBe('SUCCESS');
    expect(doc.evaluationStatus).toBe('EVALUATED');
    expect(doc.completeness).toBe('COMPLETE');
    const entries = int003All(r.json);
    expect(entries).toHaveLength(2);
    for (const e of entries) {
      expect(e.result).toBe('INDETERMINATE');
      // C2c (provenance contract §2.8): referenced records disagree, so both
      // finding-level derived keys are omitted; resolve them via evidence_refs.
      expect(e.availability).toBeUndefined();
      expect(e.provenance).toBeUndefined();
      expect(e.completeness).toBe('COMPLETE');
      expect(e.reason).toContain('source revision mismatch');
      expect(e.reason).toContain('deadbeef'); // report-side revision only; analyzed HEAD is not pinned
      expect(e.evidence_refs?.length).toBeGreaterThan(0);
      const refs = resolveEvidenceRefs(r.json, e);
      expect(refs).toHaveLength(e.evidence_refs!.length);
      expect(refs.map((record) => record.availability)).toEqual(expect.arrayContaining(['UNKNOWN', 'KNOWN']));
    }
    const proofs = scopeProofs(r.json);
    expect(proofs).toHaveLength(2);
    for (const p of proofs) {
      expect(p.sourceTier).toBe('tier3');
      expect(p.availability).toBe('UNKNOWN');
      expect(p.value).toBeNull();
    }
    c.cleanup();
  });

  it('12. forEach callback + valid tier-1 proof -> FAIL with REASON_CALLBACK (limitations.md:732)', () => {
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
    const doc = r.json as { analysisStatus?: string; evaluationStatus?: string; completeness?: string };
    expect(doc.analysisStatus).toBe('SUCCESS');
    expect(doc.evaluationStatus).toBe('EVALUATED');
    expect(doc.completeness).toBe('COMPLETE');
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    // REASON_CALLBACK verbatim (src/adapters/typescript/collector.ts:93)
    expect(v.reason).toContain('inside a callback; callback execution cannot be established statically');
    // The proof WAS admissible (tier-1 KNOWN): the FAIL comes from the Q3 require-both
    // reason gate (a callback is never a loop candidate), not from proof inadmissibility.
    expect(v.reason).not.toContain('not admissible');
    const proofs = scopeProofs(r.json);
    expect(proofs).toHaveLength(1);
    expect(proofs[0].sourceTier).toBe('tier1');
    expect(proofs[0].availability).toBe('KNOWN');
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

  it('13. comprehension in-loop assertion -> FAIL nested-block, stays unestablished (limitations.md:733)', () => {
    const c = makeCase({ pyContent: PY_COMP });
    const r = runCheck([...BASE, '--test', c.pyPath!], c.dir);
    const doc = r.json as { analysisStatus?: string; evaluationStatus?: string; completeness?: string };
    expect(doc.analysisStatus).toBe('SUCCESS');
    expect(doc.evaluationStatus).toBe('EVALUATED');
    expect(doc.completeness).toBe('COMPLETE');
    const v = int003(r.json);
    expect(v.result).toBe('FAIL');
    // REASON_NESTED_BLOCK (src/adapters/python/support.ts:95): comprehensions are
    // outside PYTHON_LOOP_TYPES (collector.ts:975), so no loop candidate is ever
    // supplied and the proof layer can never establish them — documented status only.
    expect(v.reason).toContain('inside a nested block (if/loop/try/switch)');
    c.cleanup();
  });
});
