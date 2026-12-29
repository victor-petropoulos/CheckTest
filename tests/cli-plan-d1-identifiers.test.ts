/**
 * Plan D.1 task 6 — permanent CLI-level tests pinning identifier-loop DIRECT
 * establishment (CT-INT-003, static size proof, K1 B / K2 A-scoped / K3 A
 * strict / K4 placement / K6 precedence).
 *
 * Spawn style mirrors tests/cli-plan-d-proof.test.ts: spawn `tsx src/cli.ts
 * check` per case in a temp dir, parse JSON stdout. Unlike that file these
 * cases are collector-static: NO git init and NO coverage artifacts are needed
 * (the single K6 stale-EXTERNAL case writes a covered-lines artifact and a
 * mismatched `--source-revision`, reusing the cli-plan-d-proof pattern).
 *
 * K6 precedence (run > static > stale-absent): an admissible EXTERNAL run proof
 * wins; a stale EXTERNAL proof falls back to the DIRECT static proof; the
 * kill-switch (rules.CT-INT-003.execution_proof:false) disables BOTH tiers.
 *
 * Pinned expectations follow the implementer's GREEN smokes
 * (.opencode/scratch/plan-d1-identifier-loop-proof/4-implementer-recognizers-notes.md)
 * plus the natural extensions this task adds (member toHaveLength, for-in,
 * index-for, alias/shadow/conditional/after-loop, PY member form). Cases the
 * implementer marked untested are pinned to MEASURED behavior: where a pin
 * below says "measured", it was set from the first CLI run and the discrepancy
 * with the design promise is reported in the tester checkpoint, never forced.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = process.cwd();
const TSX = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');
const CLI = join(REPO_ROOT, 'src', 'cli', 'index.ts');

/* ---- fixture source bodies (copied shape, not the scratch files) ---- */
const TS_IDENTIFIER = `import { it, expect } from 'vitest';

it('identifier loop with size assert', () => {
  const info = [1, 2, 3];
  expect(info.length).toBeGreaterThan(0);
  for (const item of info) {
    expect(item).toBeGreaterThan(0);
  }
});
`;
const TS_MEMBER_TOLENGTH = `import { it, expect } from 'vitest';

it('member expression loop with exact-length assert', () => {
  const out = { changedFunctions: [1, 2] };
  expect(out.changedFunctions).toHaveLength(2);
  for (const f of out.changedFunctions) {
    expect(f).toBeGreaterThan(0);
  }
});
`;
const TS_FORIN = `import { it, expect } from 'vitest';

it('for-in over identifier with size assert', () => {
  const map = { a: 1, b: 2 };
  expect(Object.keys(map)).toHaveLength(2);
  for (const key in map) {
    expect(map[key]).toBeGreaterThan(0);
  }
});
`;
const TS_INDEXFOR = `import { it, expect } from 'vitest';

it('index-for bounded by identifier length', () => {
  const rows = [1, 2, 3];
  expect(rows.length).toBeGreaterThan(0);
  for (let i = 0; i < rows.length; i++) {
    expect(rows[i]).toBeGreaterThan(0);
  }
});
`;
const TS_MUTATION = `import { it, expect } from 'vitest';

it('identifier loop with mutation between', () => {
  const info = [1, 2, 3];
  expect(info.length).toBeGreaterThan(0);
  info.push(4);
  for (const item of info) {
    expect(item).toBeGreaterThan(0);
  }
});
`;
const TS_REASSIGN = `import { it, expect } from 'vitest';

it('identifier reassigned to empty', () => {
  let info = [1, 2, 3];
  expect(info.length).toBeGreaterThan(0);
  info = [];
  for (const item of info) {
    expect(item).toBeGreaterThan(0);
  }
});
`;
const TS_ALIAS = `import { it, expect } from 'vitest';

it('alias-copy mutation between assert and loop', () => {
  const arr = [1, 2, 3];
  expect(arr.length).toBeGreaterThan(0);
  const v = arr;
  v.push(4);
  for (const x of arr) {
    expect(x).toBeGreaterThan(0);
  }
});
`;
const TS_SHADOW = `import { it, expect } from 'vitest';

it('inner shadowed binding, loop over shadow', () => {
  const arr = [1, 2, 3];
  expect(arr.length).toBeGreaterThan(0);
  {
    const arr = [];
    for (const x of arr) {
      expect(x).toBeGreaterThan(0);
    }
  }
});
`;
const TS_SIZE_IN_LOOP = `import { it, expect } from 'vitest';

it('size assert inside loop body', () => {
  const info = [1, 2, 3];
  for (const item of info) {
    expect(info.length).toBeGreaterThan(0);
    expect(item).toBeGreaterThan(0);
  }
});
`;
const TS_CONDITIONAL = `import { it, expect } from 'vitest';

it('conditional size assert does not establish', () => {
  const flag = Math.random() > 0.5;
  const arr = [1, 2, 3];
  if (flag) {
    expect(arr.length).toBeGreaterThan(0);
  }
  for (const x of arr) {
    expect(x).toBeGreaterThan(0);
  }
});
`;
const TS_SIZE_AFTER = `import { it, expect } from 'vitest';

it('size assert after loop does not establish', () => {
  const arr = [1, 2, 3];
  for (const x of arr) {
    expect(x).toBeGreaterThan(0);
  }
  expect(arr.length).toBeGreaterThan(0);
});
`;
const TS_NOSIZE = `import { it, expect } from 'vitest';

it('identifier loop without size assert', () => {
  const info = [1, 2, 3];
  for (const item of info) {
    expect(item).toBeGreaterThan(0);
  }
});
`;
const TS_EACH = `import { it, expect } from 'vitest';

it('forEach callback unchanged', () => {
  const info = [1, 2, 3];
  expect(info.length).toBeGreaterThan(0);
  info.forEach((x) => expect(x).toBeGreaterThan(0));
});
`;
const TS_MEMBER_MUTATION = `import { it, expect } from 'vitest';

it('member-expression mutation between assert and loop', () => {
  const out = { changedFunctions: [1, 2] };
  expect(out.changedFunctions.length).toBeGreaterThan(0);
  out.changedFunctions.push(3);
  for (const f of out.changedFunctions) {
    expect(f).toBeGreaterThan(0);
  }
});
`;
const TS_EMPTY_LITERAL = `import { it, expect } from 'vitest';

it('empty literal control stays unestablished', () => {
  for (const x of []) {
    expect(x).toBeGreaterThan(0);
  }
});
`;
const PY_IDENTIFIER = `def test_identifier_loop():
    info = [1, 2, 3]
    assert len(info) > 0
    for item in info:
        assert item > 0
`;
const PY_MEMBER_LEN = `def test_member_len_form():
    obj = {"a": 1, "b": 2}
    assert len(obj.items()) >= 1
    for value in obj.items():
        assert value > 0
`;
const PY_MUTATION = `def test_identifier_loop():
    info = [1, 2, 3]
    assert len(info) > 0
    info.append(4)
    for item in info:
        assert item > 0
`;
const PY_CONDITIONAL = `def test_conditional_len():
    info = [1, 2, 3]
    c = True
    if c:
        assert len(info) > 0
    for item in info:
        assert item > 0
`;
const PY_NOLEN = `def test_no_len_loop():
    info = [1, 2, 3]
    for item in info:
        assert item > 0
`;

/* ---- case scaffolding (no git: static-DIRECT cases need no revision) ---- */
interface Case {
  dir: string;
  tsPath?: string;
  pyPath?: string;
  covPath: string;
  cfgPath: string;
  cleanup: () => void;
}

function makeCase(opts: { tsContent?: string; pyContent?: string }): Case {
  const dir = mkdtempSync(join(tmpdir(), 'ct-d1-ident-'));
  let tsPath: string | undefined;
  let pyPath: string | undefined;
  if (opts.tsContent !== undefined) {
    tsPath = join(dir, 'sample.ts');
    writeFileSync(tsPath, opts.tsContent, 'utf8');
  }
  if (opts.pyContent !== undefined) {
    pyPath = join(dir, 'sample.py');
    writeFileSync(pyPath, opts.pyContent, 'utf8');
  }
  return {
    dir,
    tsPath,
    pyPath,
    covPath: join(dir, 'coverage.json'),
    cfgPath: join(dir, 'config-off.json'),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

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

interface RuleResult {
  rule_id?: string;
  result?: string;
  reason?: string;
}

/** Find a rule verdict: top-level ruleResults first, then the per-rule `rules[].ruleResults` view. */
function ruleVerdict(json: unknown, ruleId: string): { result: string; reason: string } {
  const doc = json as {
    ruleResults?: RuleResult[];
    rules?: Array<{ rule?: string; ruleResults?: RuleResult[] }>;
  };
  const pool: RuleResult[] = [...(doc.ruleResults ?? []), ...(doc.rules ?? []).flatMap((g) => g.ruleResults ?? [])];
  const entry = pool.find((x) => x?.rule_id === ruleId);
  if (entry === undefined) {
    throw new Error(`${ruleId} not present in ruleResults: ${JSON.stringify(doc).slice(0, 300)}`);
  }
  return { result: entry.result ?? '', reason: entry.reason ?? '' };
}

const int003 = (json: unknown) => ruleVerdict(json, 'CT-INT-003');
const int001 = (json: unknown) => ruleVerdict(json, 'CT-INT-001');

const BASE = ['check', '--type', 'UNIT', '--rule', 'CT-INT-003'];

describe('Plan D.1 identifier-loop DIRECT establishment — typescript', () => {
  it('TS identifier + preceding size assert -> INT-003 PASS (DIRECT); INT-001 spot', () => {
    const c = makeCase({ tsContent: TS_IDENTIFIER });
    const r = runCheck([...BASE, '--rule', 'CT-INT-001', '--test', c.tsPath!], c.dir);
    const v = int003(r.json);
    expect(v.result).toBe('PASS');
    expect(v.reason).toContain('established by execution_proof');
    expect(v.reason).toContain('DIRECT');
    // MEASURED (spec gap, flagged in checkpoint): INT-001 is INDETERMINATE, not
    // PASS — the DIRECT execution_proof is consumed ONLY by CT-INT-003.local_decision;
    // INT-001's established count still excludes the unestablished in-loop assert
    // (K5 count migration is Python-scoped; TS count path untouched).
    expect(int001(r.json).result).toBe('INDETERMINATE');
    c.cleanup();
  });

  it('TS member-expression + toHaveLength(2) exact K3 form -> PASS', () => {
    const c = makeCase({ tsContent: TS_MEMBER_TOLENGTH });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('PASS');
    c.cleanup();
  });

  it('TS for-in identifier + size assert -> FAIL (measured: K3 form does not resolve to the for-in binding)', () => {
    const c = makeCase({ tsContent: TS_FORIN });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('TS index-for bounded by identifier length + size assert -> FAIL (measured: bound form not established; deviation flagged)', () => {
    const c = makeCase({ tsContent: TS_INDEXFOR });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('TS mutation (push) between assert and loop -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_MUTATION });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS reassign to [] between assert and loop -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_REASSIGN });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS alias-copy mutate (let v=arr; v.push) -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_ALIAS });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS shadowed binding (inner const arr, loop over shadow) -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_SHADOW });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS size assert INSIDE loop body -> FAIL (K4 seam, 2 unestablished)', () => {
    const c = makeCase({ tsContent: TS_SIZE_IN_LOOP });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('unestablished_assertions=2');
    c.cleanup();
  });

  it('TS conditional size assert -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_CONDITIONAL });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS size assert AFTER loop -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_SIZE_AFTER });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS no-size identifier loop -> FAIL (no candidate fabrication)', () => {
    const c = makeCase({ tsContent: TS_NOSIZE });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('TS forEach callback + size assert -> FAIL (callback reason)', () => {
    const c = makeCase({ tsContent: TS_EACH });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('callback');
    c.cleanup();
  });

  it('TS member-expression mutation between assert and loop -> FAIL (nested block)', () => {
    const c = makeCase({ tsContent: TS_MEMBER_MUTATION });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('TS empty-literal control -> FAIL (vacuous, unchanged by D.1)', () => {
    const c = makeCase({ tsContent: TS_EMPTY_LITERAL });
    const v = int003(runCheck([...BASE, '--test', c.tsPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('K6: stale EXTERNAL proof (deadbeef) + identifier+size DIRECT -> PASS (DIRECT fallback)', () => {
    const c = makeCase({ tsContent: TS_IDENTIFIER });
    writeFileSync(c.covPath, JSON.stringify({ covered: { [c.tsPath!]: Array(40).fill(1) } }), 'utf8');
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
    expect(v.result).toBe('PASS');
    expect(v.reason).toContain('DIRECT');
    expect(r.stdout).toContain('execution_proof');
    c.cleanup();
  });

  it('K6 kill-switch (execution_proof:false) + identifier+size -> FAIL (both tiers disabled)', () => {
    const c = makeCase({ tsContent: TS_IDENTIFIER });
    writeFileSync(c.cfgPath, JSON.stringify({ rules: { 'CT-INT-003': { execution_proof: false } } }), 'utf8');
    const v = int003(runCheck([...BASE, '--test', c.tsPath!, '--config', c.cfgPath], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });
});

describe('Plan D.1 identifier-loop DIRECT establishment — python', () => {
  it('PY len(x)>0 assert + for loop -> PASS (DIRECT)', () => {
    const c = makeCase({ pyContent: PY_IDENTIFIER });
    const v = int003(runCheck([...BASE, '--test', c.pyPath!], c.dir).json);
    expect(v.result).toBe('PASS');
    expect(v.reason).toContain('established by execution_proof');
    expect(v.reason).toContain('DIRECT');
    c.cleanup();
  });

  it('PY member-expression len()>=1 form -> FAIL (measured: PY member form not supported; flagged)', () => {
    const c = makeCase({ pyContent: PY_MEMBER_LEN });
    const v = int003(runCheck([...BASE, '--test', c.pyPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });

  it('PY append between len assert and loop -> FAIL (nested block)', () => {
    const c = makeCase({ pyContent: PY_MUTATION });
    const v = int003(runCheck([...BASE, '--test', c.pyPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('PY conditional len assert -> FAIL (nested block)', () => {
    const c = makeCase({ pyContent: PY_CONDITIONAL });
    const v = int003(runCheck([...BASE, '--test', c.pyPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    expect(v.reason).toContain('nested block');
    c.cleanup();
  });

  it('PY no-len loop -> FAIL (no candidate fabrication)', () => {
    const c = makeCase({ pyContent: PY_NOLEN });
    const v = int003(runCheck([...BASE, '--test', c.pyPath!], c.dir).json);
    expect(v.result).toBe('FAIL');
    c.cleanup();
  });
});
