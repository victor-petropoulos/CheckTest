/**
 * P4.4 CI PR summary + annotation tests (roadmap §4.5, §4.7, §4.8).
 *
 * Extracts the inline `run:` scripts from
 * `.github/workflows/checktest-ci-example.yml` and executes them against
 * synthetic artifacts (and, for policy exit codes, the real wrapper + built
 * CLI). Covers: all nine §4.5 questions, concise/no large report inline,
 * newly-indeterminate is never counted as resolved, incomplete analysis
 * disclosure, baseline/no-baseline/not-comparable states, annotation
 * reliability (safe scope + exact report match only; no line/column; no
 * report-text interpolation), and wrapper exit codes per policy.
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { REPO_ROOT, extractStepRun, runWorkflowStep, workflowText } from './workflow-helper';

const SUMMARY_STEP = 'Build CheckTest PR summary';
const ANNOTATION_STEP = 'Report CheckTest annotations';
const SCOPE = 'tests/unit/sample.test.ts';

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ct-ci-p44-'));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function writeArtifacts(
  dir: string,
  artifacts: {
    report?: Record<string, unknown> | null;
    compare?: Record<string, unknown> | null;
    resultEnv?: Record<string, string> | null;
    checkStderr?: string | null;
  },
): void {
  mkdirSync(dir, { recursive: true });
  if (artifacts.report !== null) {
    writeFileSync(
      join(dir, 'report.json'),
      JSON.stringify(
        artifacts.report ?? {
          schemaVersion: '0.6',
          analysisStatus: 'SUCCESS',
          evaluationStatus: 'EVALUATED',
          completeness: 'COMPLETE',
          test: { file: SCOPE, type: 'UNIT' },
          summary: { total: 1, pass: 0, fail: 1, indeterminate: 0, not_applicable: 0, failed: 1 },
          ruleResults: [{ rule_id: 'CT-INT-001', result: 'FAIL', detail: 'LARGE_REPORT_SENTINEL' }],
        },
      ),
    );
  }
  if (artifacts.compare !== null) {
    writeFileSync(
      join(dir, 'baseline-compare.json'),
      JSON.stringify(
        artifacts.compare ?? {
          status: 'COMPARABLE',
          counts: {
            new: 0,
            resolved: 0,
            persistent: 0,
            changed: 0,
            newly_indeterminate: 0,
            newly_applicable: 0,
            no_longer_applicable: 0,
            unmatched_ambiguous: 0,
            not_comparable: 0,
          },
          baseline: { completeness: 'COMPLETE' },
          current: { completeness: 'COMPLETE' },
          entries: [{ category: 'new', reason: 'LARGE_COMPARE_SENTINEL' }],
          comparability: {
            status: 'COMPARABLE',
            context: {
              checktestVersionChanged: false,
              configChanged: false,
              ruleChanges: { added: [], removed: [], versionChanged: [], statusChanged: [] },
              adapterChanges: [],
              capabilityChanges: [],
              scopeAddedFiles: [],
              scopeRemovedFiles: [],
            },
          },
        },
      ),
    );
  }
  if (artifacts.resultEnv !== null) {
    const env = artifacts.resultEnv ?? {
      status: 'policy-warned',
      exit_code: '0',
      disposition: 'WARNED',
      completeness: 'COMPLETE',
      analysis_status: 'SUCCESS',
      evaluation_status: 'EVALUATED',
    };
    writeFileSync(
      join(dir, 'result.env'),
      Object.entries(env)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n') + '\n',
    );
  }
  if (artifacts.checkStderr !== null) {
    writeFileSync(
      join(dir, 'check.stderr'),
      artifacts.checkStderr ?? 'checktest: policy: WARNED (existing_failures=warn:1)\n',
    );
  }
}

function runSummary(dir: string, extraEnv: Record<string, string> = {}) {
  const stepSummary = join(dir, 'github-step-summary.md');
  const result = runWorkflowStep(
    SUMMARY_STEP,
    {
      CHECKTEST_OUT_DIR: join(dir, 'artifacts'),
      CHECKTEST_TEST: SCOPE,
      CHECKTEST_TYPE: 'UNIT',
      CHECKTEST_ARTIFACT_NAME: 'checktest-artifacts',
      CHECKTEST_RUN_URL: 'https://github.example/owner/repo/actions/runs/123',
      GITHUB_STEP_SUMMARY: stepSummary,
      ...extraEnv,
    },
    dir,
  );
  const artifactDir = extraEnv.CHECKTEST_OUT_DIR ?? join(dir, 'artifacts');
  const summaryPath = join(artifactDir, 'pr-summary.md');
  const summary = existsSync(summaryPath) ? readFileSync(summaryPath, 'utf8') : '';
  const step = existsSync(stepSummary) ? readFileSync(stepSummary, 'utf8') : '';
  return { result, summary, step };
}

function runAnnotations(dir: string, extraEnv: Record<string, string> = {}) {
  return runWorkflowStep(
    ANNOTATION_STEP,
    {
      CHECKTEST_OUT_DIR: join(dir, 'artifacts'),
      CHECKTEST_TEST: SCOPE,
      ...extraEnv,
    },
    dir,
  );
}

function comparePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const base = {
    status: 'COMPARABLE',
    counts: {
      new: 0,
      resolved: 0,
      persistent: 0,
      changed: 0,
      newly_indeterminate: 0,
      newly_applicable: 0,
      no_longer_applicable: 0,
      unmatched_ambiguous: 0,
      not_comparable: 0,
    },
    baseline: { completeness: 'COMPLETE' },
    current: { completeness: 'COMPLETE' },
    entries: [],
    comparability: {
      status: 'COMPARABLE',
      context: {
        checktestVersionChanged: false,
        configChanged: false,
        ruleChanges: { added: [], removed: [], versionChanged: [], statusChanged: [] },
        adapterChanges: [],
        capabilityChanges: [],
        scopeAddedFiles: [],
        scopeRemovedFiles: [],
      },
    },
  };
  return { ...base, ...overrides };
}

describe('workflow structure (P4.4)', () => {
  it('has summary, annotation, and artifact-upload steps with least-privilege permissions', () => {
    const workflow = workflowText();
    expect(workflow).toContain('- name: Build CheckTest PR summary');
    expect(workflow).toContain('- name: Report CheckTest annotations');
    expect(workflow).toContain('actions/upload-artifact@v5');
    expect(workflow).toContain('permissions:\n      contents: read');
    expect(workflow).not.toMatch(/^\s*pull_request_target:/m);
    expect(workflow).not.toMatch(/^\s*pull_request:/m);
    expect(extractStepRun(workflow, SUMMARY_STEP).length).toBeGreaterThan(100);
    expect(extractStepRun(workflow, ANNOTATION_STEP).length).toBeGreaterThan(100);
  });

  it('summary step is concise by construction: no report rendering and no full-report path read into output', () => {
    const script = extractStepRun(workflowText(), SUMMARY_STEP);
    expect(script).not.toContain('ruleResults');
    expect(script).not.toContain('entries[');
    expect(script).toContain('Full reports are not inlined');
  });
});

describe('PR summary (roadmap §4.5)', () => {
  it('answers all nine §4.5 questions concisely with artifact/link and no large report inline', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), {
      compare: comparePayload({
        counts: {
          new: 1,
          resolved: 2,
          persistent: 5,
          changed: 1,
          newly_indeterminate: 1,
          newly_applicable: 0,
          no_longer_applicable: 0,
          unmatched_ambiguous: 0,
          not_comparable: 0,
        },
        entries: [{ category: 'new', reason: 'LARGE_COMPARE_SENTINEL' }],
      }),
      report: {
        schemaVersion: '0.6',
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        test: { file: SCOPE, type: 'UNIT' },
        ruleResults: [{ rule_id: 'CT-INT-001', result: 'FAIL', detail: 'LARGE_REPORT_SENTINEL' }],
      },
    });
    const { result, summary, step } = runSummary(dir);
    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    for (const question of [
      '**Did CheckTest run successfully?**',
      '**Was the analysis complete?**',
      '**What scope was analyzed?**',
      '**Were there new findings?**',
      '**Were findings resolved?**',
      '**Did evidence become less complete?**',
      '**Did the rule set or configuration change?**',
      '**Did policy block or warn?**',
      '**Where can the full report be inspected?**',
    ]) {
      expect(summary).toContain(question);
    }
    expect(summary).toContain('Yes — analysis ran with a visible policy warning');
    expect(summary).toContain('Yes — completeness COMPLETE.');
    expect(summary).toContain(`\`${SCOPE}\` (type \`UNIT\`)`);
    expect(summary).toContain('new=1, changed=1');
    expect(summary).toContain('resolved=2, persistent=5');
    expect(summary).toContain('Newly indeterminate is not counted as resolved.');
    expect(summary).toContain('newly indeterminate=1');
    expect(summary).toContain('No — rule set and configuration unchanged');
    expect(summary).toContain('Yes — policy warned (disposition WARNED; job continues).');
    expect(summary).toContain('checktest: policy: WARNED (existing_failures=warn:1)');
    expect(summary).toContain('Artifact `checktest-artifacts`');
    expect(summary).toContain('https://github.example/owner/repo/actions/runs/123');
    expect(summary).toContain('Full reports are not inlined.');
    // No large report / per-entry data inline (bounded summary).
    expect(summary).not.toContain('LARGE_REPORT_SENTINEL');
    expect(summary).not.toContain('LARGE_COMPARE_SENTINEL');
    expect(summary.split('\n').length).toBeLessThanOrEqual(20);
    // Step summary receives the same concise summary.
    expect(step).toBe(summary);
  });

  it('reports rule set / configuration changes from comparison context', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), {
      compare: comparePayload({
        comparability: {
          status: 'PARTIAL',
          context: {
            checktestVersionChanged: true,
            configChanged: true,
            ruleChanges: {
              added: ['CT-INT-099'],
              removed: [],
              versionChanged: [{ ruleId: 'CT-INT-001', before: '1.0', after: '1.1' }],
              statusChanged: [],
            },
            adapterChanges: [{ adapterId: 'typescript-jest-adapter', kind: 'version_changed' }],
            capabilityChanges: [],
            scopeAddedFiles: [],
            scopeRemovedFiles: [],
          },
        },
      }),
    });
    const { summary } = runSummary(dir);
    expect(summary).toContain(
      'Yes — configuration changed; rules added; rule versions changed; adapters changed; CheckTest version changed.',
    );
  });

  it('never counts newly indeterminate findings as resolved (resolved=0, newly_indeterminate=2)', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), {
      compare: comparePayload({
        counts: {
          new: 0,
          resolved: 0,
          persistent: 0,
          changed: 0,
          newly_indeterminate: 2,
          newly_applicable: 0,
          no_longer_applicable: 0,
          unmatched_ambiguous: 0,
          not_comparable: 0,
        },
      }),
    });
    const { summary } = runSummary(dir);
    expect(summary).toContain('resolved=0');
    expect(summary).toContain('newly indeterminate=2');
    expect(summary).toContain('Newly indeterminate is not counted as resolved.');
    expect(summary).not.toContain('resolved=2');
    expect(summary).toContain('Yes — newly indeterminate=2 (not resolved)');
  });

  it('discloses INCOMPLETE analysis even when policy CLEAR/ignore and evidence fell', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), {
      report: {
        schemaVersion: '0.6',
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'INCOMPLETE',
        test: { file: SCOPE, type: 'UNIT' },
        ruleResults: [{ rule_id: 'CT-INT-001', result: 'INDETERMINATE' }],
      },
      compare: comparePayload({
        current: { completeness: 'INCOMPLETE' },
        counts: {
          new: 0,
          resolved: 0,
          persistent: 0,
          changed: 1,
          newly_indeterminate: 1,
          newly_applicable: 0,
          no_longer_applicable: 0,
          unmatched_ambiguous: 0,
          not_comparable: 0,
        },
      }),
      resultEnv: {
        status: 'policy-clear',
        exit_code: '0',
        disposition: 'CLEAR',
        completeness: 'INCOMPLETE',
        analysis_status: 'SUCCESS',
        evaluation_status: 'EVALUATED',
      },
      checkStderr: 'checktest: policy: CLEAR (incomplete_analysis=ignore:1)\n',
    });
    const { summary } = runSummary(dir);
    expect(summary).toContain('No — completeness INCOMPLETE (disclosed regardless of policy action).');
    expect(summary).toContain('CLEAR is not a rule PASS');
    expect(summary).toContain(
      'Yes — completeness fell from COMPLETE to INCOMPLETE; newly indeterminate=1 (not resolved).',
    );
    expect(summary).toContain('checktest: policy: CLEAR (incomplete_analysis=ignore:1)');
  });

  it('states no-baseline explicitly without fabricating new/resolved claims', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), { compare: null, resultEnv: null, checkStderr: null, report: undefined });
    const { summary } = runSummary(dir);
    expect(summary).toContain('Not evaluated — no baseline configured');
    expect(summary).toContain('Not compared — no baseline configured.');
    expect(summary).not.toContain('resolved=');
  });

  it('NOT_COMPARABLE baseline claims no delta and no resolution', () => {
    const dir = makeTmp();
    writeArtifacts(join(dir, 'artifacts'), {
      compare: comparePayload({
        status: 'NOT_COMPARABLE',
        counts: {
          new: 0,
          resolved: 0,
          persistent: 0,
          changed: 0,
          newly_indeterminate: 0,
          newly_applicable: 0,
          no_longer_applicable: 0,
          unmatched_ambiguous: 0,
          not_comparable: 3,
        },
      }),
    });
    const { summary } = runSummary(dir);
    expect(summary).toContain('Not comparable — no delta forced');
    expect(summary).toContain('Not comparable — no resolution claimed');
    expect(summary).toContain('newly indeterminate=0 is not counted as resolved');
  });

  it('handles missing artifacts without crashing and never fabricates success', () => {
    const dir = makeTmp();
    mkdirSync(join(dir, 'artifacts'), { recursive: true });
    const { result, summary } = runSummary(dir);
    expect(result.status).toBe(0);
    expect(summary).toContain('Unknown — no wrapper result.env');
    expect(summary).toContain('Unknown — completeness unavailable.');
    expect(summary).toContain('Not evaluated — no baseline configured');
  });
});

describe('annotations — reliable locations only', () => {
  function writePolicyBlocked(dir: string, reportFile: string = SCOPE, extraReport: Record<string, unknown> = {}) {
    writeArtifacts(join(dir, 'artifacts'), {
      report: {
        schemaVersion: '0.6',
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        test: { file: reportFile, type: 'UNIT' },
        ruleResults: [{ rule_id: 'CT-INT-001', result: 'FAIL', detail: '::error::PWNED_SENTINEL' }],
        ...extraReport,
      },
      compare: null,
      resultEnv: {
        status: 'policy-blocked',
        exit_code: '1',
        disposition: 'BLOCKED',
        completeness: 'COMPLETE',
        analysis_status: 'SUCCESS',
        evaluation_status: 'EVALUATED',
      },
      checkStderr: 'checktest: policy: BLOCKED (existing_failures=block:1)\n',
    });
  }

  it('emits a file-level annotation ONLY when explicit scope matches report.test.file; never line/column', () => {
    const dir = makeTmp();
    writePolicyBlocked(dir);
    const result = runAnnotations(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      `::error file=${SCOPE},title=CheckTest policy::CI result BLOCKED (disposition BLOCKED, exit 1)`,
    );
    expect(result.stdout).not.toContain('line=');
    expect(result.stdout).not.toContain('col=');
    expect(result.stdout).not.toContain('PWNED_SENTINEL');
  });

  it('falls back to job-level only when report.test.file does not match the explicit scope', () => {
    const dir = makeTmp();
    writePolicyBlocked(dir, 'tests/unit/other.test.ts');
    const result = runAnnotations(dir);
    expect(result.stdout).toContain('::error title=CheckTest policy::CI result BLOCKED');
    expect(result.stdout).not.toContain('file=');
  });

  it('rejects unsafe scope paths (absolute, traversal, annotation-property chars, newline) — job-level only', () => {
    for (const unsafeScope of [
      '/etc/passwd',
      '../outside.test.ts',
      'tests/a,b.test.ts',
      'tests/a:b.test.ts',
      'tests/a%.test.ts',
      'tests/x.test.ts\n::error::PWNED_SENTINEL',
    ]) {
      const dir = makeTmp();
      writePolicyBlocked(dir, unsafeScope);
      const result = runAnnotations(dir, { CHECKTEST_TEST: unsafeScope });
      expect(result.stdout).not.toContain('file=');
      expect(result.stdout).not.toContain('PWNED_SENTINEL');
    }
  });

  it('maps every wrapper status to its fixed annotation level/title', () => {
    const cases: Array<[string, string, string]> = [
      ['policy-blocked', 'error', 'CheckTest policy'],
      ['policy-warned', 'warning', 'CheckTest policy'],
      ['no-verdict', 'error', 'CheckTest analysis'],
      ['policy-clear', 'notice', 'CheckTest policy'],
      ['success', 'notice', 'CheckTest'],
      ['baseline-failure', 'error', 'CheckTest baseline'],
      ['tool-failure', 'error', 'CheckTest tool'],
    ];
    for (const [status, level, title] of cases) {
      const dir = makeTmp();
      writeArtifacts(join(dir, 'artifacts'), {
        report: null,
        compare: null,
        resultEnv: {
          status,
          exit_code: status === 'baseline-failure' ? '2' : status === 'policy-blocked' ? '1' : '0',
          disposition: status === 'policy-blocked' ? 'BLOCKED' : status === 'policy-warned' ? 'WARNED' : 'NONE',
          completeness: 'COMPLETE',
          analysis_status: 'SUCCESS',
          evaluation_status: 'EVALUATED',
        },
        checkStderr: '',
      });
      const result = runAnnotations(dir, { CHECKTEST_TEST: 'not-a-safe-scope' });
      expect(result.stdout).toContain(`::${level} title=${title}::`);
    }
  });

  it('missing result.env produces a job-level warning (never silent)', () => {
    const dir = makeTmp();
    mkdirSync(join(dir, 'artifacts'), { recursive: true });
    const result = runAnnotations(dir);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('::warning title=CheckTest::wrapper produced no result.env (tool failure)');
  });
});

describe('exit codes per policy — wrapper end-to-end (built CLI)', () => {
  const FIXTURE = join(REPO_ROOT, 'tests', 'fixtures', 'ct-int-001', 'case-02-no-assertion', 'sample.test.ts');
  const WRAPPER = join(REPO_ROOT, 'examples', 'ci', 'run-checktest-ci.sh');
  const CLI_BIN = join(REPO_ROOT, 'bin', 'checktest.js');

  function wrapperConfig(dir: string, policy?: Record<string, unknown>): string {
    const path = join(dir, 'checktest.config.json');
    writeFileSync(path, JSON.stringify(policy === undefined ? {} : { policy }));
    return path;
  }

  function runWrapper(dir: string, configPath: string, extraEnv: Record<string, string> = {}) {
    const outDir = join(dir, 'out');
    const result = spawnSync('bash', [WRAPPER], {
      cwd: REPO_ROOT,
      env: {
        PATH: process.env.PATH ?? '',
        CHECKTEST_BIN: CLI_BIN,
        CHECKTEST_CONFIG: configPath,
        CHECKTEST_TEST: FIXTURE,
        CHECKTEST_TYPE: 'UNIT',
        CHECKTEST_OUT_DIR: outDir,
        ...extraEnv,
      },
      encoding: 'utf8',
    });
    const envPath = join(outDir, 'result.env');
    const envText = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
    const parse = (key: string) => envText.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1];
    return { status: result.status, env: parse, outDir, stderr: result.stderr ?? '', stdout: result.stdout ?? '' };
  }

  it('existing_failures warn → exit 0 + policy-warned; block → exit 1 + policy-blocked; ignore → exit 0 + policy-clear', () => {
    expect(existsSync(CLI_BIN)).toBe(true);
    expect(spawnSync('jq', ['--version']).status).toBe(0);

    const warnDir = makeTmp();
    const warn = runWrapper(warnDir, wrapperConfig(warnDir, { existing_failures: 'warn' }));
    expect(warn.status).toBe(0);
    expect(warn.env('status')).toBe('policy-warned');
    expect(warn.env('disposition')).toBe('WARNED');
    expect(warn.env('exit_code')).toBe('0');

    const blockDir = makeTmp();
    const block = runWrapper(blockDir, wrapperConfig(blockDir, { existing_failures: 'block' }));
    expect(block.status).toBe(1);
    expect(block.env('status')).toBe('policy-blocked');
    expect(block.env('disposition')).toBe('BLOCKED');
    expect(block.env('exit_code')).toBe('1');

    const ignoreDir = makeTmp();
    const ignore = runWrapper(ignoreDir, wrapperConfig(ignoreDir, { existing_failures: 'ignore' }));
    expect(ignore.status).toBe(0);
    expect(ignore.env('status')).toBe('policy-clear');
    expect(ignore.env('disposition')).toBe('CLEAR');
    expect(ignore.env('exit_code')).toBe('0');
  });

  it('missing baseline is an explicit exit-2 baseline-failure (never a policy condition / silent pass)', () => {
    const dir = makeTmp();
    const run = runWrapper(dir, wrapperConfig(dir, { existing_failures: 'warn' }), {
      CHECKTEST_BASELINE: join(dir, 'missing-baseline.json'),
    });
    expect(run.status).toBe(2);
    expect(run.env('status')).toBe('baseline-failure');
  });

  it('configuration validation failure exits 1 as tool-failure (fail closed before analysis)', () => {
    const dir = makeTmp();
    const configPath = join(dir, 'bad-config.json');
    writeFileSync(configPath, JSON.stringify({ policy: { bogus_condition: 'block' } }));
    const run = runWrapper(dir, configPath);
    expect(run.status).toBe(1);
    expect(run.env('status')).toBe('tool-failure');
  });

  it('CheckTest execution error (non-runnable CLI) exits 1 as tool-failure', () => {
    const dir = makeTmp();
    const run = runWrapper(dir, wrapperConfig(dir, { existing_failures: 'warn' }), {
      CHECKTEST_BIN: join(dir, 'missing-checktest-bin'),
    });
    expect(run.status).toBe(1);
    expect(run.env('status')).toBe('tool-failure');
  });
});
