/**
 * U7 multi-rule CLI — repeatable `--rule` (mini-plan task 4; tests for the
 * src/cli.ts:143/212-222/276-279/890-908 + src/reporters/json.ts:274-285/370
 * surface landed by mini-plan tasks 1-3).
 *
 * Contract under test:
 *
 *  1. `--rule X --rule Y` evaluates BOTH named ACTIVE rules on one test file.
 *     The report gains an additive `rules` array ONLY when >1 rule was evaluated
 *     (json.ts:370) — a single entry (even one repeated flag, deduped at
 *     cli.ts:218) keeps the legacy shape byte-for-byte.
 *  2. Top-level `ruleResults`/`summary` aggregate ALL named rules (sum/union
 *     across per-rule results). Per-rule numbers remain available in
 *     `rules[i].ruleResults`/`rules[i].summary`.
 *  3. D6 DRAFT opt-in: the loop iterates ONLY `options.rules` (cli.ts:890-893),
 *     never `allRules()`. A registered DRAFT rule is therefore absent from any
 *     output unless it is named explicitly. The filter is what keeps an
 *     aborted DRAFT scope out of `summary.failed`: a DRAFT rule evaluated
 *     WITHOUT opt-in aborts (null finding → summarize()'s `failed` bucket,
 *     json.ts:242-246) — the negative control below constructs exactly that
 *     abort and shows the shipped loop never performs it.
 *  4. Exit code follows the SET of scope evaluations (any rule decided -> 0;
 *     every rule aborted -> 2), never `analysis.status`.
 *
 * Same public seams as tests/cli.test.ts: real fixture on disk, real registry,
 * real engine, stdout captured through the write spy.
 */

import { join } from 'path';

import { main } from '../src/cli';
import { createApplication, createDefaultCheckRunner } from '../src/application/composition';
import { TestType } from '../src/core/analysis';
import { CT_INT_001 } from '../src/rules/ct-int-001';
import { CT_INT_003 } from '../src/rules/ct-int-003';
import { CT_INT_004 } from '../src/rules/ct-int-004';
import { RuleMetadata, RuleStatus } from '../src/core/rule';

const CASE_ROOT = join(__dirname, 'fixtures', 'ct-int-001');

function fixture(caseName: string, file = 'sample.test.ts'): string {
  return join(CASE_ROOT, caseName, file);
}

const SUBJECT = fixture('case-01-standard-assertion');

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

/** The report the CLI wrote to stdout, parsed. Throws if it is not valid JSON. */
function report(): Record<string, any> {
  return JSON.parse(stdout) as Record<string, any>;
}

/** One check run whose full stdout is returned as the parsed JSON. */
function runCli(args: string[]): { code: number; json: Record<string, any> } {
  const code = main(args, application);
  return { code, json: report() };
}

/**
 * Synthetic DRAFT rule (mini-plan task 4 acceptance + council clause 3). It is a
 * CLONE of the shipped ACTIVE CT-INT-003 metadata with status flipped to DRAFT
 * and a unique test-scope id, so it registers cleanly and produces a REAL
 * verdict when named. Registered only inside this file (never a shipped rule),
 * which is the only way to exercise D6 — the shipped registry has no DRAFT rule.
 * The id is registry-valid (ID_PATTERN ^CT-[A-Z]+-[0-9]{3}$, registry.ts:20) and
 * namespaced DRAFT-9xx so it cannot collide with a shipped or sibling-test id.
 */
const DRAFT_RULE: RuleMetadata = { ...CT_INT_003, id: 'CT-DRAFT-902', status: RuleStatus.DRAFT };
/**
 * A second DRAFT clone (source: the ACTIVE CT-INT-004, whose
 * required_evidence is ['assertion_count'] — ct-int-004.ts:46 — NOT a coverage
 * record). It demonstrates BOTH halves of D6:
 *   - evaluated WITHOUT opt-in (what the banned `allRules()` loop would do), it
 *     ABORTS: null finding, zero ruleResults, summary.failed 1, exit 2 — the
 *     inflation the loop-level filter exists to prevent;
 *   - named through the CLI, `--rule` IS the opt-in (cli.ts:221
 *     `options.ruleExplicit = true` → cli.ts:887 explicitRuleIds), the D6 gate
 *     passes and it decides like its source rule.
 */
const UNEVALUATED_DRAFT_RULE: RuleMetadata = { ...CT_INT_004, id: 'CT-DRAFT-903', status: RuleStatus.DRAFT };
/**
 * Synthetic DEPRECATED rule (F4): a clone of the ACTIVE CT-INT-001 carrying a
 * `deprecatedSince` version, so the multi-rule vs single-rule envelope can be
 * compared on the deprecation key without a shipped deprecated rule.
 */
const DEPRECATED_RULE: RuleMetadata = {
  ...CT_INT_001,
  id: 'CT-DEPR-904',
  status: RuleStatus.DEPRECATED,
  deprecatedSince: '0.5.0',
};

/**
 * Composed application carrying the synthetic lifecycle rules (WP-02 task 7):
 * main(argv, application) and the default check runner share this registry.
 */
const application = createApplication();
application.rules.registerRule(DRAFT_RULE);
application.rules.registerRule(UNEVALUATED_DRAFT_RULE);
application.rules.registerRule(DEPRECATED_RULE);
const runAnalysis = createDefaultCheckRunner({ application });

describe('multi-rule report shape (--rule repeated)', () => {
  it('two --rule flags on one test file -> both named rules evaluated, rules[] length 2 with per-rule results + summary', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-003',
    ]);
    expect(code).toBe(0);
    expect(stderr).toBe('');
    expect(json.evaluationStatus).toBe('EVALUATED');
    expect(json.schemaVersion).toBe('0.6');
    expect(json.rules).toHaveLength(2);
    expect(json.rules.map((r: any) => r.rule)).toEqual(['CT-INT-001', 'CT-INT-003']);
    for (const entry of json.rules) {
      expect(entry.ruleResults.length).toBeGreaterThan(0);
      expect(entry.summary).toHaveProperty('total');
      // Every record in a per-rule bucket belongs to that rule.
      for (const record of entry.ruleResults) {
        expect(record.rule_id).toBe(entry.rule);
      }
    }
  });

  it('top-level ruleResults/summary aggregate ALL named rules; per-rule sub-reports stay intact', () => {
    // A single ACTIVE rule run gives the shape each rules[] entry must hold.
    const first = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001']);
    const single = first.json;
    stdout = '';
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-003',
    ]);
    expect(code).toBe(0);
    // Per-rule sub-reports remain intact and match a single-rule run.
    expect(json.rules[0].ruleResults).toEqual(single.ruleResults);
    expect(json.rules[0].summary).toEqual(single.summary);
    // Top-level aggregates every rule (not a first-rule mirror).
    expect(json.ruleResults).toEqual([...json.rules[0].ruleResults, ...json.rules[1].ruleResults]);
    const expectedSummary = { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 };
    for (const entry of json.rules) {
      for (const k of Object.keys(expectedSummary) as (keyof typeof expectedSummary)[]) {
        expectedSummary[k] += entry.summary[k];
      }
    }
    expect(json.summary).toEqual(expectedSummary);

    // Mixed case: CT-COV-001 decides INDETERMINATE (no line_coverage record) while
    // CT-INT-001 passes — top-level summary is the sum of both per-rule summaries.
    stdout = '';
    const mixed = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001', '--rule', 'CT-COV-001']);
    expect(mixed.code).toBe(0);
    expect(mixed.json.rules).toHaveLength(2);
    expect(mixed.json.rules[0].summary).toEqual(json.rules[0].summary);
    expect(mixed.json.rules[1].summary).toEqual({
      total: 1,
      pass: 0,
      fail: 0,
      indeterminate: 1,
      not_applicable: 0,
      failed: 0,
    });
    expect(mixed.json.summary).toEqual({
      total: 2,
      pass: 1,
      fail: 0,
      indeterminate: 1,
      not_applicable: 0,
      failed: 0,
    });
    expect(mixed.json.ruleResults.map((r: any) => r.rule_id).sort()).toEqual(['CT-COV-001', 'CT-INT-001']);
  });

  it('testResults carries ALL named rules per test (F2 regression)', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-003',
    ]);
    expect(code).toBe(0);
    expect(json.testResults).toHaveLength(1);
    const entry = json.testResults[0];
    // Every named rule's verdict for this declaration is present, in rule order.
    expect(entry.ruleResults.map((r: any) => r.rule_id)).toEqual(['CT-INT-001', 'CT-INT-003']);
    for (const record of entry.ruleResults) {
      expect(record.test_id).toBe(entry.test.id);
    }
    // Same findings as the authoritative top-level slice for this test.
    expect(entry.ruleResults).toEqual(json.ruleResults.filter((r: any) => r.test_id === entry.test.id));
  });

  it('testResults with a file-level-only rule (CT-MUT-001): one entry per test, no index shift, no mislabel (F1 regression)', () => {
    const twoTests = fixture('case-16-per-test-mixed');
    const { code, json } = runCli([
      '--test',
      twoTests,
      '--type',
      'UNIT',
      '--rule',
      'CT-MUT-001',
      '--rule',
      'CT-INT-001',
    ]);
    expect(code).toBe(0);
    // Pre-fix positional pairing dropped the first test and mislabeled the
    // second under the synthesized CT-MUT-001 subject scope (testResults 1).
    expect(json.testResults).toHaveLength(2);
    const ids = json.testResults.map((t: any) => t.test.id);
    expect(new Set(ids).size).toBe(2);
    for (const entry of json.testResults) {
      expect(entry.ruleResults.length).toBeGreaterThan(0);
      for (const record of entry.ruleResults) {
        // Each finding belongs to the declaration of its own entry.
        expect(record.test_id).toBe(entry.test.id);
        expect(record.rule_id).toBe('CT-INT-001');
      }
      expect(entry.ruleResults).toEqual(json.ruleResults.filter((r: any) => r.test_id === entry.test.id));
    }
    // The file-level-only verdict stays at the subject level, never on a test.
    expect(json.ruleResults.some((r: any) => r.rule_id === 'CT-MUT-001' && r.test_id === undefined)).toBe(true);
    expect(JSON.stringify(json.testResults)).not.toContain('CT-MUT-001');
  });

  it('multi-rule top-level omits deprecatedSince while single-rule carries it (F4)', () => {
    const single = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', DEPRECATED_RULE.id]);
    expect(single.code).toBe(0);
    expect(single.json.deprecatedSince).toBe('0.5.0');
    stdout = '';
    const multi = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001', '--rule', DEPRECATED_RULE.id]);
    expect(multi.code).toBe(0);
    expect(multi.json.rules).toHaveLength(2);
    // No single evaluated rule exists in a multi-rule run: the top-level key is
    // omitted deliberately (per-rule identity lives in rules[]).
    expect(multi.json).not.toHaveProperty('deprecatedSince');
  });

  it('per-rule deprecatedSince: rules[] entry for a deprecated rule carries it, non-deprecated entries omit the key (L-4)', () => {
    const multi = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001', '--rule', DEPRECATED_RULE.id]);
    expect(multi.code).toBe(0);
    expect(multi.json.rules).toHaveLength(2);
    const active = multi.json.rules.find((r: any) => r.rule === 'CT-INT-001');
    const deprecated = multi.json.rules.find((r: any) => r.rule === DEPRECATED_RULE.id);
    expect(deprecated.deprecatedSince).toBe('0.5.0');
    // Present-only: a rule that declares none omits the key (never an empty string).
    expect(active).not.toHaveProperty('deprecatedSince');
    // Top-level stays absent in a multi-rule run (F4 preserved).
    expect(multi.json).not.toHaveProperty('deprecatedSince');
  });

  it('single-rule DEPRECATED_RULE run keeps the legacy shape: no rules key (rules[] length>1 gate)', () => {
    // Top-level `deprecatedSince` for this single-rule path is pinned by the F4
    // test above; here only the rules-key absence is pinned.
    const { code, json } = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', DEPRECATED_RULE.id]);
    expect(code).toBe(0);
    expect(json).not.toHaveProperty('rules');
    expect(json.ruleResults).toHaveLength(1);
    expect(json.ruleResults[0].rule_id).toBe(DEPRECATED_RULE.id);
  });

  it('the same --rule repeated twice is deduped: single entry, no rules key (legacy shape)', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-001',
    ]);
    expect(code).toBe(0);
    expect(json).not.toHaveProperty('rules');
    expect(json.ruleResults).toHaveLength(1);
    expect(json.ruleResults[0].rule_id).toBe('CT-INT-001');
  });

  it('a single --rule emits no rules key (legacy single-rule shape)', () => {
    const { code, json } = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-003']);
    expect(code).toBe(0);
    expect(json).not.toHaveProperty('rules');
    expect(json.ruleResults.length).toBeGreaterThan(0);
    for (const record of json.ruleResults) {
      expect(record.rule_id).toBe('CT-INT-003');
    }
  });

  it('no --rule -> default [CT-INT-001], no rules key, legacy bytes identical to the explicit single-rule run', () => {
    const defaultRun = main(['--test', SUBJECT, '--type', 'UNIT'], application);
    const defaultStdout = stdout;
    expect(defaultRun).toBe(0);
    const defaultReport = JSON.parse(defaultStdout) as Record<string, any>;
    expect(defaultReport).not.toHaveProperty('rules');
    expect(defaultReport.ruleResults.length).toBeGreaterThan(0);
    expect(defaultReport.ruleResults[0].rule_id).toBe('CT-INT-001');
    expect(defaultReport.evaluationStatus).toBe('EVALUATED');
    // The default run is byte-identical to the explicit single-rule run.
    stdout = '';
    const explicitRun = main(['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001'], application);
    expect(explicitRun).toBe(0);
    expect(stdout).toBe(defaultStdout);
  });
});

describe('D6 DRAFT opt-in through the multi-rule loop', () => {
  it('a registered DRAFT rule that is NOT named is absent from the output (loop iterates only named rules)', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-003',
    ]);
    expect(code).toBe(0);
    expect(json.rules).toHaveLength(2);
    expect(json.rules.map((r: any) => r.rule)).not.toContain(DRAFT_RULE.id);
    expect(JSON.stringify(json)).not.toContain(DRAFT_RULE.id);
  });

  it('the default run (no --rule) never reports the DRAFT rule and summary.failed has no aborted scope', () => {
    const { code, json } = runCli(['--test', SUBJECT, '--type', 'UNIT']);
    expect(code).toBe(0);
    expect(JSON.stringify(json)).not.toContain(DRAFT_RULE.id);
    expect(json.summary.failed).toBe(0);
    expect(json.summary.total).toBe(1);
  });

  it('negative control — a DRAFT rule evaluated WITHOUT opt-in aborts and WOULD inflate summary.failed', () => {
    // The banned path (evaluate every registered rule) makes every unnamed
    // DRAFT abort at the D6 gate: finding === null, no verdict, zero
    // ruleResults, and summarize() counts the null-finding scope as `failed`
    // (json.ts:242-246). Constructed through the runAnalysis seam with
    // `ruleExplicit` absent — exactly what allRules() iteration would mean.
    // Naming a rule through the CLI can NEVER produce this state: --rule sets
    // `ruleExplicit` (cli.ts:221), so the gate always passes.
    const { report: json, exitCode } = runAnalysis({
      test: SUBJECT,
      type: TestType.UNIT,
      rules: [UNEVALUATED_DRAFT_RULE.id],
      format: 'json',
    });
    expect(exitCode).toBe(2);
    const parsed = JSON.parse(json) as Record<string, any>;
    expect(parsed.evaluationStatus).toBe('FAILED');
    expect(parsed.ruleResults).toEqual([]);
    expect(parsed.summary.total).toBe(1);
    expect(parsed.summary.failed).toBe(1);
  });

  it('the same DRAFT named through the CLI decides — --rule IS the opt-in that lifts the gate', () => {
    // ct-int-004.ts:46 required_evidence is ['assertion_count'], which the
    // case-01 envelope supplies, so opted-in it decides like its source rule.
    const { code, json } = runCli(['--test', SUBJECT, '--type', 'UNIT', '--rule', UNEVALUATED_DRAFT_RULE.id]);
    expect(code).toBe(0);
    expect(json).not.toHaveProperty('rules');
    expect(json.ruleResults).toHaveLength(1);
    expect(json.ruleResults[0].rule_id).toBe(UNEVALUATED_DRAFT_RULE.id);
    expect(json.ruleResults[0].result).toBe('PASS');
    expect(json.summary.failed).toBe(0);
  });

  it('summary.failed never counts an aborted DRAFT scope in a shipped run: the unnamed draft is never iterated while named ACTIVE rules decide', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-INT-003',
    ]);
    expect(code).toBe(0);
    expect(JSON.stringify(json)).not.toContain(UNEVALUATED_DRAFT_RULE.id);
    expect(json.rules).toHaveLength(2);
    // Named ACTIVE rules decided → zero aborted scopes counted; the registered
    // draft that WOULD abort (see the negative control above) was never
    // iterated, so its null-finding scope cannot reach summary.failed.
    expect(json.summary.failed).toBe(0);
    expect(json.rules.every((r: any) => r.summary.failed === 0)).toBe(true);
  });

  it('a DRAFT rule named via --rule is evaluated alongside an ACTIVE rule (D6 opt-in): rules[] holds both with real verdicts', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      DRAFT_RULE.id,
    ]);
    expect(code).toBe(0);
    expect(json.rules).toHaveLength(2);
    expect(json.rules.map((r: any) => r.rule)).toEqual(['CT-INT-001', DRAFT_RULE.id]);
    const draft = json.rules[1];
    expect(draft.ruleResults.length).toBeGreaterThan(0);
    expect(draft.ruleResults[0].rule_id).toBe(DRAFT_RULE.id);
    expect(['PASS', 'FAIL', 'INDETERMINATE', 'NOT_APPLICABLE']).toContain(draft.ruleResults[0].result);
    // A clone carries the SOURCE rule's local_decision verbatim, so its reason
    // text names the original id. The verdict is real regardless: this scope was
    // evaluated, not aborted.
    expect(String(draft.ruleResults[0].reason)).toContain('unestablished_assertions=');
  });

  it('a DRAFT scope that DECIDES contributes 0 to summary.failed (opting-in draft + ACTIVE, case-01)', () => {
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      DRAFT_RULE.id,
    ]);
    // Both scopes DECIDED (the DRAFT clone passes on case-01), so neither the
    // mirror nor the per-rule buckets count an aborted scope.
    expect(code).toBe(0);
    for (const entry of json.rules) {
      expect(entry.summary.failed).toBe(0);
    }
    expect(json.summary.failed).toBe(0);
  });
});

describe('multi-rule exit code (decided = any rule decided)', () => {
  it('two named rules both decided -> exit 0', () => {
    const code = main(
      ['--test', SUBJECT, '--type', 'UNIT', '--rule', 'CT-INT-001', '--rule', 'CT-INT-003'],
      application,
    );
    expect(code).toBe(0);
    expect(report().evaluationStatus).toBe('EVALUATED');
  });

  it('all rules abort (FAILED analysis) -> exit 2 with empty rules[] and each per-rule summary counting the abort', () => {
    const broken = fixture('case-11-collector-failure', 'broken.test.ts');
    const { report: json, exitCode } = runAnalysis({
      test: broken,
      type: TestType.UNIT,
      rules: ['CT-INT-001', 'CT-INT-003'],
      format: 'json',
    });
    expect(exitCode).toBe(2);
    const parsed = JSON.parse(json) as Record<string, any>;
    expect(parsed.analysisStatus).toBe('FAILED');
    expect(parsed.evaluationStatus).toBe('FAILED');
    expect(parsed.rules).toHaveLength(2);
    expect(parsed.rules.every((r: any) => r.ruleResults.length === 0)).toBe(true);
    // Aborted scopes ARE counted as failed per rule (json.ts:242-246, the
    // existing contract): each per-rule sub-report counts its own abort, and the
    // top-level summary aggregates across all rules (sum of per-rule summaries).
    expect(parsed.rules.every((r: any) => r.summary.failed === 1)).toBe(true);
    expect(parsed.rules.every((r: any) => r.summary.total === 1)).toBe(true);
    const expectedFailed = { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 };
    for (const r of parsed.rules) {
      for (const k of Object.keys(expectedFailed) as (keyof typeof expectedFailed)[]) {
        expectedFailed[k] += r.summary[k];
      }
    }
    expect(parsed.summary).toEqual(expectedFailed);
    expect(parsed.summary.failed).toBe(2);
  });

  it('a file-level-only rule (CT-MUT-001, no per-test scopes) alongside a deciding rule -> exit 0 and per-rule sub-report carries its subject verdict', () => {
    // CT-MUT-001 is file-level-only: with no --mutation-report its subject-level
    // evaluation is still decided (INDETERMINATE is a verdict). The per-rule
    // sub-report must serialize that subject scope so its total matches the
    // top-level aggregate (splash-gap U1 fix).
    const { code, json } = runCli([
      '--test',
      SUBJECT,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--rule',
      'CT-MUT-001',
    ]);
    expect(code).toBe(0);
    expect(json.rules).toHaveLength(2);
    expect(json.evaluationStatus).toBe('EVALUATED');
    expect(json.rules[1].rule).toBe('CT-MUT-001');
    expect(json.rules[1].summary).toEqual({
      total: 1,
      pass: 0,
      fail: 0,
      indeterminate: 1,
      not_applicable: 0,
      failed: 0,
    });
    expect(json.rules[1].ruleResults).toHaveLength(1);
    expect(json.rules[1].ruleResults[0].result).toBe('INDETERMINATE');
    // Top-level aggregate includes the file-level-only subject scope.
    expect(json.summary.total).toBe(json.rules[0].summary.total + json.rules[1].summary.total);
  });
});
