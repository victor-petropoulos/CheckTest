/**
 * CLI plan tests (Layer 2, plan tasks 2-5).
 *
 * `checktest plan --test <file>` is a read-only rule-readiness probe: it
 * resolves the analysis adapter, collects the source analysis, and reports,
 * for each registered ACTIVE rule, whether source evidence alone satisfies its
 * `required_evidence` (`readiness: 'source-satisfiable'`) or an external report
 * flag is still missing (`readiness: 'missing-external-evidence'` + a plural
 * `requiredFlags[]`). It runs NO rule evaluation, writes NO report/provenance/
 * run-log, and suggests — but never executes — a `checktest check` command.
 *
 * Pinned against the implementer's landed `src/cli.ts` (tasks 2-4), not a global
 * pre-task-2 RED. The zero-ACTIVE branch (activeRules.length === 0 → stderr
 * warning + `rules: []`) is unreachable through `main()`, which registers seven
 * ACTIVE rules before dispatch; it is asserted as "unreachable" here, never
 * claimed exercised.
 */

import { join } from 'path';
import { mkdtempSync, rmSync, readdirSync } from 'fs';
import { tmpdir } from 'os';

import { main } from '../src/cli';
import { createApplication } from '../src/application/composition';
import { RuleStatus } from '../src/core/rule';

const TS_FIXTURE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
const PY_FIXTURE = join(__dirname, 'fixtures', 'conformance', 'fixtures', 'CF-ASSERT-001', 'sample.py');
const README = join(__dirname, '..', 'README.md');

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

/** The plan payload the CLI wrote to stdout, parsed. Throws if it is not valid JSON. */
function plan(): Record<string, any> {
  return JSON.parse(stdout) as Record<string, any>;
}

describe('CLI plan: JSON shape (ts fixture, success, exit 0)', () => {
  it('exits 0 and emits parseable JSON of kind "plan"', () => {
    const code = main(['plan', '--test', TS_FIXTURE, '--json']);
    expect(code).toBe(0);
    expect(() => plan()).not.toThrow();
    expect(plan().kind).toBe('plan');
  });

  it('top-level shape: schemaVersion 1.0, dispatch {adapterId, decidedBy}, test {file, declaredType}, analysis', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const json = plan();
    expect(json.schemaVersion).toBe('1.0');
    expect(json.dispatch.adapterId).toBe('typescript-jest-adapter');
    expect(json.dispatch.decidedBy).toBe('manifest');
    expect(json.test.file).toBe(TS_FIXTURE);
    expect(json.test.declaredType).toBe('UNKNOWN');
    expect(json.analysis).toEqual({ status: 'SUCCESS', completeness: 'COMPLETE' });
  });

  it('declarations: count + items carrying verbatim {id, name, line, declaration}', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const d = plan().declarations;
    expect(d.count).toBe(1);
    expect(Array.isArray(d.items)).toBe(true);
    expect(d.items.length).toBe(1);
    expect(d.items[0].id).toContain('sample.test.ts#it@8:0');
    expect(d.items[0].name).toBe('adds two numbers');
    expect(d.items[0].line).toBe(8);
    expect(d.items[0].declaration).toBe('it');
  });

  it('per-rule entries are verbatim registry facts: id/applies_to/required_evidence + readiness + requiredFlags[]', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const rules = plan().rules;
    expect(rules.map((r: any) => r.id)).toEqual([
      'CT-INT-001',
      'CT-INT-003',
      'CT-INT-004',
      'CT-INT-005',
      'CT-COV-001',
      'CT-MUT-001',
      'CT-FRESH-001',
      'CT-INT-006',
      'CT-DET-001',
      'CT-EXC-001',
    ]);
    const byId = Object.fromEntries(rules.map((r: any) => [r.id, r]));
    // integrity rules: source-satisfiable, no external flags, applies_to all-five
    for (const id of [
      'CT-INT-001',
      'CT-INT-003',
      'CT-INT-004',
      'CT-INT-005',
      'CT-INT-006',
      'CT-DET-001',
      'CT-EXC-001',
    ]) {
      expect(byId[id].readiness).toBe('source-satisfiable');
      expect(byId[id].requiredFlags).toEqual([]);
      expect(byId[id].applies_to).toEqual(['UNIT', 'COMPONENT', 'INTEGRATION', 'CONTRACT', 'E2E']);
    }
    expect(byId['CT-INT-001'].required_evidence).toEqual(['assertion_count']);
    expect(byId['CT-INT-003'].required_evidence).toEqual(['assertion_count', 'unestablished_assertion']);
    expect(byId['CT-INT-004'].required_evidence).toEqual(['assertion_count']);
    expect(byId['CT-INT-005'].required_evidence).toEqual(['assertion_count', 'mock_interception_unverified']);
    // coverage rule: one missing flag
    expect(byId['CT-COV-001'].readiness).toBe('missing-external-evidence');
    expect(byId['CT-COV-001'].required_evidence).toEqual(['line_coverage']);
    expect(byId['CT-COV-001'].requiredFlags).toEqual(['--coverage-report']);
    // mutation rule: UNIT/COMPONENT only, one missing flag
    expect(byId['CT-MUT-001'].readiness).toBe('missing-external-evidence');
    expect(byId['CT-MUT-001'].applies_to).toEqual(['UNIT', 'COMPONENT']);
    expect(byId['CT-MUT-001'].required_evidence).toEqual(['mutation_score']);
    expect(byId['CT-MUT-001'].requiredFlags).toEqual(['--mutation-report']);
    // freshness rule: needs BOTH external flags
    expect(byId['CT-FRESH-001'].readiness).toBe('missing-external-evidence');
    expect(byId['CT-FRESH-001'].required_evidence).toEqual(['line_coverage', 'mutation_score']);
    expect(byId['CT-FRESH-001'].requiredFlags).toEqual(['--coverage-report', '--mutation-report']);
  });

  it('satisfiableRuleIds lists only the source-satisfiable rules', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    expect(plan().satisfiableRuleIds).toEqual([
      'CT-INT-001',
      'CT-INT-003',
      'CT-INT-004',
      'CT-INT-005',
      'CT-INT-006',
      'CT-DET-001',
      'CT-EXC-001',
    ]);
  });

  it('suggestedCommand: binary form, repeated --rule per satisfiable id, no external flags, no npx, carries the passed --test path', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const cmd = plan().suggestedCommand;
    expect(cmd).toMatch(/^checktest check /);
    expect(cmd).toContain(TS_FIXTURE);
    expect(cmd).toContain('--rule CT-INT-001');
    expect(cmd).toContain('--rule CT-INT-003');
    expect(cmd).toContain('--rule CT-INT-004');
    // missing-evidence paths live in requiredFlags, never in the command:
    expect(cmd).not.toContain('--coverage-report');
    expect(cmd).not.toContain('--mutation-report');
    expect(cmd).not.toContain('npx');
  });

  it('advisory field labels the suggestedCommand as advisory', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const advisory = plan().advisory;
    expect(typeof advisory).toBe('string');
    expect(advisory.length).toBeGreaterThan(0);
  });
});

describe('CLI plan: exit codes', () => {
  it('unsupported extension (.md) → exit 2 WITH the JSON payload on stdout (dispatch unsupported, rules [])', () => {
    const code = main(['plan', '--test', README, '--json']);
    expect(code).toBe(2);
    const json = plan(); // payload is on stdout, parseable even on the exit-2 path
    expect(json.kind).toBe('plan');
    expect(json.schemaVersion).toBe('1.0');
    expect(json.dispatch).toEqual({ adapterId: null, decidedBy: 'unsupported', reason: 'no adapter matched' });
    expect(json.rules).toEqual([]);
  });

  it('missing file → exit 2 WITH the JSON payload on stdout (doctor-mirroring unresolvable dispatch)', () => {
    const missing = join(tmpdir(), 'checktest-plan-missing-should-not-exist.test.ts');
    const code = main(['plan', '--test', missing, '--json']);
    expect(code).toBe(2);
    const json = plan();
    expect(json.kind).toBe('plan');
    expect(json.dispatch.decidedBy).toBe('unsupported');
    expect(json.rules).toEqual([]);
  });

  it('no --test → usage exit 1, error on stderr', () => {
    const code = main(['plan', '--json']);
    expect(code).toBe(1);
    expect(stderr).toContain('--test <path> required');
    expect(stdout).toBe('');
  });

  it('unknown flag --provenance → usage exit 1', () => {
    const code = main(['plan', '--test', TS_FIXTURE, '--provenance', 'p.json']);
    expect(code).toBe(1);
    expect(stderr).toContain("unknown argument '--provenance'");
  });

  it('--format (any value) → usage exit 1 (plan is JSON-only)', () => {
    const code = main(['plan', '--test', TS_FIXTURE, '--format', 'sarif']);
    expect(code).toBe(1);
    expect(stderr).toContain("unknown argument '--format'");
  });
});

describe('CLI plan: --json and --type', () => {
  it('--json is accepted explicitly (exit 0, not an unknown-arg error)', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
  });

  it('WITHOUT --json → identical JSON (JSON is the default and only format)', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const withJson = plan();
    stdout = '';
    expect(main(['plan', '--test', TS_FIXTURE])).toBe(0);
    const withoutJson = plan();
    expect(withoutJson).toEqual(withJson);
  });

  it('--type UNIT is echoed in test.declaredType; applies_to lists stay unchanged (registry fact)', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const unknown = plan();
    expect(unknown.test.declaredType).toBe('UNKNOWN');

    stdout = '';
    expect(main(['plan', '--test', TS_FIXTURE, '--type', 'UNIT', '--json'])).toBe(0);
    const unit = plan();
    expect(unit.test.declaredType).toBe('UNIT');

    // applies_to is a registry fact independent of the declared type — identical between runs:
    const appliesOf = (j: Record<string, any>) => j.rules.map((r: any) => [r.id, r.applies_to]);
    expect(appliesOf(unit)).toEqual(appliesOf(unknown));
    // the advisory command gains --type only when the caller declared it:
    expect(unit.suggestedCommand).toContain('--type UNIT');
    expect(unknown.suggestedCommand).not.toContain('--type');
  });

  it('invalid --type value → usage exit 1', () => {
    const code = main(['plan', '--test', TS_FIXTURE, '--type', 'BOGUS', '--json']);
    expect(code).toBe(1);
    expect(stderr).toContain("invalid --type 'BOGUS'");
  });

  it('python fixture resolves python-pytest-adapter; COV/MUT/FRESH rules are missing-external-evidence', () => {
    expect(main(['plan', '--test', PY_FIXTURE, '--json'])).toBe(0);
    const json = plan();
    expect(json.dispatch.adapterId).toBe('python-pytest-adapter');
    const byId = Object.fromEntries(json.rules.map((r: any) => [r.id, r]));
    expect(byId['CT-COV-001'].requiredFlags).toEqual(['--coverage-report']);
    expect(byId['CT-MUT-001'].requiredFlags).toEqual(['--mutation-report']);
    expect(byId['CT-FRESH-001'].requiredFlags).toEqual(['--coverage-report', '--mutation-report']);
    expect(json.satisfiableRuleIds).toEqual([
      'CT-INT-001',
      'CT-INT-003',
      'CT-INT-004',
      'CT-INT-005',
      'CT-INT-006',
      'CT-DET-001',
      'CT-EXC-001',
    ]);
  });
});

describe('CLI plan: read-only (writes no report file, embeds no report)', () => {
  it('plan JSON carries no report-only fields (testResults / evaluationStatus / ruleResults)', () => {
    expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    const json = plan();
    expect(json.testResults).toBeUndefined();
    expect(json.evaluationStatus).toBeUndefined();
    expect(json.ruleResults).toBeUndefined();
  });

  it('plan run creates no file in the working directory (temp-dir cwd, absolute fixture path)', () => {
    const origCwd = process.cwd();
    const root = mkdtempSync(join(tmpdir(), 'ct-plan-readonly-'));
    const before = readdirSync(root).sort();
    process.chdir(root);
    try {
      // From a foreign cwd, manifest detection walks up from cwd and falls back
      // to "extension" dispatch — so do NOT pin decidedBy here. The read-only
      // concern is purely that plan writes no file into the working directory.
      expect(main(['plan', '--test', TS_FIXTURE, '--json'])).toBe(0);
    } finally {
      process.chdir(origCwd);
    }
    expect(readdirSync(root).sort()).toEqual(before); // still empty
    rmSync(root, { recursive: true, force: true });
  });
});

describe('CLI plan: zero-ACTIVE branch is unreachable via main() (NOT exercised)', () => {
  // The composed application registers the built-in rules BEFORE main()
  // dispatches to runPlan, so allRules().filter(status === ACTIVE) is never
  // empty on the CLI path. The zero-ACTIVE branch (activeRules.length === 0 →
  // stderr warning + rules: []) therefore cannot be reached through
  // `checktest plan` and is NOT evaluated here. We only document that the
  // ACTIVE list the CLI path uses is non-empty.
  it('registry-derived ACTIVE rule list is non-empty on the CLI path (related assertion)', () => {
    main(['plan', '--test', TS_FIXTURE, '--json']);
    const active = createApplication()
      .rules.allRules()
      .filter((r) => r.status === RuleStatus.ACTIVE);
    expect(active.length).toBeGreaterThan(0);
    expect(plan().rules.length).toBeGreaterThan(0);
  });
});
