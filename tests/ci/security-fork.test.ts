/**
 * P4.5 security and fork-safety tests at the P4.2/P4.3/P4.4 CI boundary.
 *
 * Two kinds of evidence, kept separate:
 *  1. Workflow/wrapper structure: least privilege, no secrets, pinned inputs,
 *     read-only baseline handling, bounded artifacts. Static checks only —
 *     they cannot prove hosted-runner token isolation (declared limitation).
 *  2. Executed behavior: the workflow's own path/token validators are run as
 *     bash unit probes, inline summary/annotation steps are executed against
 *     hostile artifacts, and the real wrapper is driven end-to-end against the
 *     built CLI for baseline and exit-code paths.
 *
 * No production code is changed. No workflow is mutated to make a test pass;
 * the optional CHECKTEST_WORKFLOW_PATH override lets a COPY be used solely for
 * red-capability mutation checks.
 */

import { spawnSync } from 'child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { REPO_ROOT, extractStepRun, runWorkflowStep, workflowText } from './workflow-helper';

jest.setTimeout(30000);

const SUMMARY_STEP = 'Build CheckTest PR summary';
const ANNOTATION_STEP = 'Report CheckTest annotations';
const SAFE_SCOPE = 'tests/unit/sample.test.ts';
const WRAPPER = join(REPO_ROOT, 'examples', 'ci', 'run-checktest-ci.sh');
const CLI_BIN = join(REPO_ROOT, 'bin', 'checktest.js');
const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures', 'ct-int-001');
const SAMPLE_BASELINE = join(REPO_ROOT, 'examples', 'ci', 'baseline.json');

const ALL_IGNORE = {
  new_failures: 'ignore',
  existing_failures: 'ignore',
  indeterminate: 'ignore',
  incomplete_analysis: 'ignore',
  unsupported_capability: 'ignore',
  not_applicable: 'ignore',
};

const tmpDirs: string[] = [];
function makeTmp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ct-ci-p45-'));
  tmpDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function fixture(caseName: string, file = 'sample.test.ts'): string {
  return join(FIXTURES, caseName, file);
}

/** Execute one bash validator function from an inline workflow step in isolation. */
function probeValidator(stepName: string, fnName: string, value: string) {
  const lines = extractStepRun(workflowText(), stepName).split('\n');
  const startPattern = new RegExp('^' + fnName + '\\(\\) \\{');
  const start = lines.findIndex((line) => startPattern.test(line));
  if (start === -1) throw new Error(`validator ${fnName} not found in step ${stepName}`);
  let end = start + 1;
  while (end < lines.length && lines[end] !== '}') end += 1;
  if (end >= lines.length) throw new Error(`validator ${fnName} has no closing brace`);
  const body = lines.slice(start, end + 1).join('\n');
  const script = `${body}\nif ${fnName} "$PROBE_VALUE"; then printf SAFE; else printf UNSAFE; fi\n`;
  const result = spawnSync('bash', ['-c', script], {
    env: { PATH: process.env.PATH ?? '', PROBE_VALUE: value },
    encoding: 'utf8',
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

interface ArtifactValues {
  report?: Record<string, unknown> | null;
  resultEnv?: Record<string, string> | null;
  checkStderr?: string | null;
}

function writeArtifacts(dir: string, values: ArtifactValues): string {
  const outDir = join(dir, 'artifacts');
  mkdirSync(outDir, { recursive: true });
  if (values.report !== null) {
    writeFileSync(
      join(outDir, 'report.json'),
      JSON.stringify(
        values.report ?? {
          schemaVersion: '0.6',
          analysisStatus: 'SUCCESS',
          evaluationStatus: 'EVALUATED',
          completeness: 'COMPLETE',
          test: { file: SAFE_SCOPE, type: 'UNIT' },
          summary: { total: 1, pass: 0, fail: 1, indeterminate: 0, not_applicable: 0, failed: 0 },
        },
      ),
    );
  }
  if (values.resultEnv !== null) {
    const env = values.resultEnv ?? {
      status: 'policy-blocked',
      exit_code: '1',
      disposition: 'BLOCKED',
      completeness: 'COMPLETE',
      analysis_status: 'SUCCESS',
      evaluation_status: 'EVALUATED',
    };
    writeFileSync(
      join(outDir, 'result.env'),
      Object.entries(env)
        .map(([key, value]) => `${key}=${value}`)
        .join('\n') + '\n',
    );
  }
  if (values.checkStderr !== null) {
    writeFileSync(
      join(outDir, 'check.stderr'),
      values.checkStderr ?? 'checktest: policy: BLOCKED (existing_failures=block:1)\n',
    );
  }
  return outDir;
}

function runSummary(dir: string, extraEnv: Record<string, string> = {}) {
  runWorkflowStep(
    SUMMARY_STEP,
    {
      CHECKTEST_OUT_DIR: join(dir, 'artifacts'),
      CHECKTEST_TEST: SAFE_SCOPE,
      CHECKTEST_TYPE: 'UNIT',
      CHECKTEST_ARTIFACT_NAME: 'checktest-artifacts',
      ...extraEnv,
    },
    dir,
  );
  return readFileSync(join(dir, 'artifacts', 'pr-summary.md'), 'utf8');
}

function runAnnotations(dir: string, extraEnv: Record<string, string> = {}) {
  return runWorkflowStep(
    ANNOTATION_STEP,
    {
      CHECKTEST_OUT_DIR: join(dir, 'artifacts'),
      CHECKTEST_TEST: SAFE_SCOPE,
      ...extraEnv,
    },
    dir,
  );
}

function writeConfig(dir: string, name: string, content: unknown): string {
  const path = join(dir, `${name}.json`);
  writeFileSync(path, JSON.stringify(content));
  return path;
}

function runWrapper(
  dir: string,
  configPath: string,
  overrides: Record<string, string> = {},
): { status: number | null; env: (key: string) => string | undefined; outDir: string; stderr: string } {
  const outDir = join(dir, 'out');
  const result = spawnSync('bash', [WRAPPER], {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      CHECKTEST_BIN: CLI_BIN,
      CHECKTEST_CONFIG: configPath,
      CHECKTEST_TEST: fixture('case-02-no-assertion'),
      CHECKTEST_TYPE: 'UNIT',
      CHECKTEST_OUT_DIR: outDir,
      ...overrides,
    },
    encoding: 'utf8',
  });
  const envPath = join(outDir, 'result.env');
  const envText = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  return {
    status: result.status,
    env: (key: string) => envText.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1],
    outDir,
    stderr: result.stderr ?? '',
  };
}

describe('workflow security posture (roadmap §4.6, §7.5)', () => {
  it('uses least-privilege permissions and no privileged trigger or secret', () => {
    const workflow = workflowText();
    expect(workflow).toMatch(/^\s*permissions:\s*\n\s+contents:\s*read\s*$/m);
    expect(/\b(?:contents|issues|pull-requests|actions|id-token|deployments):\s*write\b/.test(workflow)).toBe(false);
    expect(workflow).toMatch(/^\s*workflow_dispatch:\s*$/m);
    expect(/^\s*(?:pull_request|pull_request_target|workflow_run|push)\s*:/m.test(workflow)).toBe(false);
    expect(/\$\{\{[^}]*\bsecrets\./.test(workflow)).toBe(false);
    expect(/\bgithub\.token\b|\bGITHUB_TOKEN\b/.test(workflow)).toBe(false);
    expect(/^\s+[A-Z_]*(?:TOKEN|SECRET|PASSWORD|KEY)\s*:/m.test(workflow)).toBe(false);
  });

  it('never sends secrets into an untrusted run script', () => {
    const workflow = workflowText();
    const scripts = ['Run CheckTest CI wrapper', SUMMARY_STEP, ANNOTATION_STEP].map((stepName) =>
      extractStepRun(workflow, stepName),
    );
    expect(scripts.every((script) => script.length > 10)).toBe(true);
    expect(scripts.some((script) => script.includes('${{'))).toBe(false);
    expect(scripts.some((script) => /\bsecrets\.|\bgithub\.token\b|\bGITHUB_TOKEN\b/.test(script))).toBe(false);
  });

  it('pins the CLI version and action dependencies', () => {
    const workflow = workflowText();
    const wrapper = readFileSync(WRAPPER, 'utf8');
    expect(workflow).toMatch(/CHECKTEST_CLI_VERSION:\s*'2\.13\.0'/);
    expect(wrapper).toContain('CHECKTEST_CLI_VERSION="${CHECKTEST_CLI_VERSION:-2.13.0}"');
    expect(wrapper).toContain('npx --yes "checktest-cli@${CHECKTEST_CLI_VERSION}"');
    expect(workflow).toContain('uses: actions/checkout@v5');
    expect(workflow).toContain('uses: actions/setup-node@v5');
    expect(workflow).toContain('uses: actions/upload-artifact@v5');
    expect(/uses:\s*[^@\s]+@(?!v\d+|[0-9a-f]{40})/m.test(workflow)).toBe(false);
  });

  it('keeps baseline handling read-only and disables run-log writes', () => {
    const wrapper = readFileSync(WRAPPER, 'utf8');
    expect(wrapper).toContain('baseline validate --baseline');
    expect(wrapper).toContain('baseline compare');
    expect(wrapper).toContain('--format json --no-log');
    expect(/\bbaseline\s+(?:create|replace|update|write)\b/.test(wrapper)).toBe(false);
    expect(wrapper).not.toContain('> "$CHECKTEST_BASELINE"');
    expect(wrapper).not.toContain('tee "$CHECKTEST_BASELINE"');
  });

  it('bounds artifact retention and does not mask upload failure', () => {
    const workflow = workflowText();
    expect(workflow).toContain('if: always()');
    expect(workflow).toContain('path: checktest-artifacts/');
    expect(workflow).toContain('retention-days: 14');
    expect(workflow).toContain('if-no-files-found: warn');
    expect(/continue-on-error:\s*true/.test(workflow)).toBe(false);
    expect(extractStepRun(workflow, ANNOTATION_STEP)).not.toContain('ruleResults');
  });
});

describe('path and token validators — executed unit probes (§7.5)', () => {
  const unsafePaths = [
    '',
    '/etc/passwd',
    '../outside.test.ts',
    'tests/../../outside.test.ts',
    'tests/a.test.ts\n::error::PWNED',
    'tests/a.test.ts\r::error::PWNED',
    'tests/a,b.test.ts',
    'tests/a:b.test.ts',
    'tests/a%.test.ts',
    'tests/a b.test.ts',
    'tests/$HOME.test.ts',
    'tests/*.test.ts',
  ];

  it('is_safe_path rejects traversal, absolute paths, and annotation/injection characters', () => {
    const verdicts = unsafePaths.map((value) => probeValidator(SUMMARY_STEP, 'is_safe_path', value).stdout.trim());
    expect(verdicts).toEqual(unsafePaths.map(() => 'UNSAFE'));
    const safePaths = [SAFE_SCOPE, 'examples/ci/fixtures/sample.ts', 'tests/a-b_c.test.ts'];
    expect(safePaths.map((value) => probeValidator(SUMMARY_STEP, 'is_safe_path', value).stdout.trim())).toEqual(
      safePaths.map(() => 'SAFE'),
    );
  });

  it('is_safe_scope rejects the same hostile inputs before a file annotation can be built', () => {
    expect(unsafePaths.map((value) => probeValidator(ANNOTATION_STEP, 'is_safe_scope', value).stdout.trim())).toEqual(
      unsafePaths.map(() => 'UNSAFE'),
    );
    expect(probeValidator(ANNOTATION_STEP, 'is_safe_scope', SAFE_SCOPE).stdout.trim()).toBe('SAFE');
  });

  it('is_safe_token rejects newline, shell, and annotation metacharacters in status values', () => {
    const unsafeTokens = ['', 'BLOCKED\n::error::PWNED', 'BLOCKED;rm -rf /', 'BLOCKED=1', 'BLOCKED/evil', 'BLOCKED%0a'];
    expect(unsafeTokens.map((value) => probeValidator(SUMMARY_STEP, 'is_safe_token', value).stdout.trim())).toEqual(
      unsafeTokens.map(() => 'UNSAFE'),
    );
    const safeTokens = ['BLOCKED', 'WARNED', 'CLEAR', 'NONE', 'COMPLETE', 'INCOMPLETE'];
    expect(safeTokens.map((value) => probeValidator(SUMMARY_STEP, 'is_safe_token', value).stdout.trim())).toEqual(
      safeTokens.map(() => 'SAFE'),
    );
  });
});

describe('untrusted artifacts cannot inject workflow commands or privileged locations', () => {
  it('a hostile report.test.file is never used for scope display or a file annotation', () => {
    const dir = makeTmp();
    const hostile = 'tests/../../::error::PWNED\r\nfile=evil.ts';
    writeArtifacts(dir, {
      report: {
        schemaVersion: '0.6',
        analysisStatus: 'SUCCESS',
        evaluationStatus: 'EVALUATED',
        completeness: 'COMPLETE',
        test: { file: hostile, type: 'UNIT' },
      },
    });
    const summary = runSummary(dir);
    const annotations = runAnnotations(dir);
    expect(summary).toContain(`\`${SAFE_SCOPE}\` (type \`UNIT\`)`);
    expect(summary).not.toContain('PWNED');
    expect(summary).not.toContain('evil.ts');
    expect(annotations.stdout).not.toContain('file=');
    expect(annotations.stdout).not.toContain('PWNED');
    expect(annotations.stdout).toContain('::error title=CheckTest policy::');
  });

  it('an unsafe explicit scope cannot become a file annotation even if the report agrees', () => {
    const dir = makeTmp();
    const hostile = 'tests/a.test.ts\n::error::PWNED';
    writeArtifacts(dir, { report: { test: { file: hostile, type: 'UNIT' }, completeness: 'COMPLETE' } });
    const annotations = runAnnotations(dir, { CHECKTEST_TEST: hostile });
    expect(annotations.stdout).not.toContain('file=');
    expect(annotations.stdout).not.toContain('PWNED');
  });

  it('hostile result.env values cannot alter the fixed annotation title or inject text', () => {
    const dir = makeTmp();
    writeArtifacts(dir, {
      resultEnv: {
        status: 'policy-blocked::error::PWNED',
        exit_code: '1::error::PWNED',
        disposition: 'BLOCKED::error::PWNED',
      },
    });
    const annotations = runAnnotations(dir);
    expect(annotations.stdout).not.toContain('PWNED');
    expect(annotations.stdout).toContain('title=CheckTest tool::');
    expect(annotations.stdout).toContain('exit ?');
  });

  it('run URL and artifact-name injection fall back to safe values', () => {
    const dir = makeTmp();
    writeArtifacts(dir, {});
    const summary = runSummary(dir, {
      CHECKTEST_RUN_URL: 'https://good.example/x)\n::error::PWNED',
      CHECKTEST_ARTIFACT_NAME: 'checktest`::error::PWNED',
    });
    expect(summary).not.toContain('PWNED');
    expect(summary).not.toContain('](');
    expect(summary).toContain('on this workflow run');
    expect(summary).toContain('Artifact `checktest-artifacts`');
  });

  it('CLI disclosure text does not become a workflow command in the step summary', () => {
    const dir = makeTmp();
    writeArtifacts(dir, {
      checkStderr: 'checktest: policy: WARNED (existing_failures=warn:1)::error::PWNED\n::error::PWNED2',
    });
    const summary = runSummary(dir);
    expect(summary.split('\n').some((line) => line.trim().startsWith('::error'))).toBe(false);
    expect(runAnnotations(dir).stdout).not.toContain('PWNED');
  });
});

describe('missing, invalid, and inaccessible baseline handling (roadmap §4.7)', () => {
  it('missing, malformed, and directory-as-file baselines fail closed as baseline-failure', () => {
    expect(existsSync(CLI_BIN)).toBe(true);
    expect(spawnSync('jq', ['--version']).status).toBe(0);
    const dir = makeTmp();
    const config = writeConfig(dir, 'policy', { policy: { existing_failures: 'warn' } });
    const missing = join(dir, 'missing-baseline.json');
    const malformed = join(dir, 'malformed-baseline.json');
    writeFileSync(malformed, 'not json');
    const inaccessible = join(dir, 'a-directory');
    mkdirSync(inaccessible);

    const runs = [missing, malformed, inaccessible].map((baseline) =>
      runWrapper(dir, config, { CHECKTEST_BASELINE: baseline }),
    );
    expect(runs.every((run) => run.status !== 0)).toBe(true);
    expect(runs.map((run) => run.env('status'))).toEqual(['baseline-failure', 'baseline-failure', 'baseline-failure']);
    expect(runs.map((run) => run.env('disposition'))).toEqual(['NONE', 'NONE', 'NONE']);
    expect(runs.map((run) => existsSync(join(run.outDir, 'report.json')))).toEqual([false, false, false]);
    expect(runs.every((run) => run.env('exit_code') !== '0')).toBe(true);
  });

  it('a valid baseline is not modified by an analysis run', () => {
    const dir = makeTmp();
    const baseline = join(dir, 'baseline.json');
    writeFileSync(baseline, readFileSync(SAMPLE_BASELINE));
    const before = readFileSync(baseline, 'utf8');
    const config = writeConfig(dir, 'policy', { policy: { existing_failures: 'warn' } });
    const run = runWrapper(dir, config, {
      CHECKTEST_BASELINE: baseline,
      CHECKTEST_REPOSITORY_ID: 'victor-petropoulos/CheckTest',
    });
    expect(run.status).toBe(0);
    expect(run.env('status')).toBe('policy-warned');
    expect(readFileSync(baseline, 'utf8')).toBe(before);
  });
});

describe('exit-code matrix at the CI boundary (roadmap §4.7)', () => {
  interface MatrixCase {
    name: string;
    config: unknown;
    file?: string;
    overrides?: Record<string, string>;
    status: string;
    code: number;
    disposition?: string;
  }

  const cases: MatrixCase[] = [
    {
      name: 'no policy / no findings',
      config: {},
      file: fixture('case-01-standard-assertion'),
      status: 'success',
      code: 0,
    },
    {
      name: 'CLEAR on ignored FAIL',
      config: { policy: { existing_failures: 'ignore' } },
      status: 'policy-clear',
      code: 0,
      disposition: 'CLEAR',
    },
    {
      name: 'WARNED on existing FAIL',
      config: { policy: { existing_failures: 'warn' } },
      status: 'policy-warned',
      code: 0,
      disposition: 'WARNED',
    },
    {
      name: 'BLOCKED on existing FAIL',
      config: { policy: { existing_failures: 'block' } },
      status: 'policy-blocked',
      code: 1,
      disposition: 'BLOCKED',
    },
    {
      name: 'INDETERMINATE blocked is not FAIL',
      config: { policy: { ...ALL_IGNORE, indeterminate: 'block' } },
      file: fixture('case-03-unsupported-api'),
      status: 'policy-blocked',
      code: 1,
      disposition: 'BLOCKED',
    },
    {
      name: 'unsupported capability blocked',
      config: { policy: { ...ALL_IGNORE, unsupported_capability: 'block' } },
      file: fixture('case-10-unsupported-framework'),
      status: 'policy-blocked',
      code: 1,
      disposition: 'BLOCKED',
    },
    {
      name: 'incomplete analysis blocked',
      config: { policy: { ...ALL_IGNORE, incomplete_analysis: 'block' } },
      file: fixture('case-09-partial-collection'),
      status: 'policy-blocked',
      code: 1,
      disposition: 'BLOCKED',
    },
    {
      name: 'no verdict stays exit 2',
      config: {},
      file: fixture('case-11-collector-failure', 'broken.test.ts'),
      status: 'no-verdict',
      code: 2,
    },
    {
      name: 'invalid config is tool-failure',
      config: { policy: { bogus_condition: 'block' } },
      status: 'tool-failure',
      code: 1,
    },
    {
      name: 'non-runnable CLI is tool-failure',
      config: {},
      status: 'tool-failure',
      code: 1,
      overrides: { CHECKTEST_BIN: join(makeTmp(), 'missing-checktest-bin') },
    },
  ];

  it('maps every policy/tool/analysis outcome to its documented CLI exit code and wrapper status', () => {
    const actual = cases.map((testCase) => {
      const dir = makeTmp();
      const config = writeConfig(dir, 'config', testCase.config);
      const run = runWrapper(dir, config, {
        ...(testCase.file ? { CHECKTEST_TEST: testCase.file } : {}),
        ...(testCase.overrides ?? {}),
      });
      return {
        name: testCase.name,
        status: run.status,
        resultStatus: run.env('status'),
        exitCode: run.env('exit_code'),
        disposition: run.env('disposition'),
      };
    });
    expect(actual).toEqual(
      cases.map((testCase) => ({
        name: testCase.name,
        status: testCase.code,
        resultStatus: testCase.status,
        exitCode: String(testCase.code),
        disposition: testCase.disposition ?? 'NONE',
      })),
    );
  });

  it('INDETERMINATE under a block policy stays INDETERMINATE and never becomes FAIL', () => {
    const dir = makeTmp();
    const config = writeConfig(dir, 'policy', {
      policy: { ...ALL_IGNORE, incomplete_analysis: 'ignore', indeterminate: 'block' },
    });
    const run = runWrapper(dir, config, { CHECKTEST_TEST: fixture('case-03-unsupported-api') });
    expect(run.status).toBe(1);
    const report = JSON.parse(readFileSync(join(run.outDir, 'report.json'), 'utf8')) as {
      analysisStatus: string;
      summary: { fail: number; indeterminate: number };
      ruleResults: Array<{ result: string }>;
    };
    expect(report.analysisStatus).toBe('SUCCESS');
    expect(report.summary.fail).toBe(0);
    expect(report.summary.indeterminate).toBe(1);
    expect(report.ruleResults[0].result).toBe('INDETERMINATE');
  });

  it('multiple findings in one explicit scope still yield one deterministic disposition', () => {
    const dir = makeTmp();
    const config = writeConfig(dir, 'policy', { policy: { existing_failures: 'block' } });
    const run = runWrapper(dir, config, { CHECKTEST_TEST: fixture('case-16-per-test-mixed') });
    expect(run.status).toBe(1);
    expect(run.env('status')).toBe('policy-blocked');
    const report = JSON.parse(readFileSync(join(run.outDir, 'report.json'), 'utf8')) as {
      summary: { total: number; fail: number };
    };
    expect(report.summary.total).toBe(2);
    expect(report.summary.fail).toBe(1);
  });
});
