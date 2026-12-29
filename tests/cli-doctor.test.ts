/**
 * CLI doctor tests (Phase 2a extended with --config effective settings).
 *
 * Verifies that `doctor --json` surfaces effective/resolved config settings
 * when --config is provided, and that config validation rejects unknown
 * rules[].status values with a clear UsageError.
 */

import { isAbsolute, join } from 'path';
import { mkdirSync, writeFileSync, mkdtempSync, rmSync, readFileSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { main, probeAgentSkill, UsageError } from '../src/cli';
import { createDefaultCheckRunner } from '../src/application/composition';
import { loadConfig } from '../src/core/config';

const CASE_ROOT = join(__dirname, 'fixtures', 'ct-int-001');

/** The real check pipeline over the composed built-in application. */
const runAnalysis = createDefaultCheckRunner();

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

/** The report the CLI wrote to stdout, parsed. Throws if it is not valid JSON. */
function report(): Record<string, any> {
  return JSON.parse(stdout) as Record<string, any>;
}

describe('CLI doctor (Phase 2a extended with --config)', () => {
  // ── doctor without --config ──────────────────────────────────────

  it('doctor --json: no config supplied, env mode exits 0', () => {
    const code = main(['doctor', '--json']);
    expect(code).toBe(0);
    const json = report();
    expect(json.kind).toBe('doctor');
    expect(json.mode).toBe('env');
    expect(json.config).toBeDefined();
    // CAM-4(a): effective settings are always surfaced; absent config resolves
    // to a null revision and no applied overrides.
    expect(json.config.effective).toEqual({ sourceRevision: null, overrides: [] });
  });

  // ── doctor with --config ────────────────────────────────────────

  it('doctor --json with --config: config status is valid when file is readable', () => {
    const cfg = join(__dirname, '..', 'tmp', 'phase5-config', 'minimal.json');
    mkdirSync(join(__dirname, '..', 'tmp', 'phase5-config'), { recursive: true });
    writeFileSync(
      cfg,
      JSON.stringify({ rules: { 'CT-INT-001': { severity: 'info' } }, sourceRevision: 'abc123' }),
      'utf8',
    );
    const code = main(['doctor', '--json', '--config', cfg]);
    expect(code).toBe(0);
    const json = report();
    expect(json.kind).toBe('doctor');
    expect(json.mode).toBe('env');
    expect(json.config).toBeDefined();
    expect(json.config.status).toBe('valid');
    expect(json.config.supplied).toBe(true);
    expect(json.config.path).toBe(cfg);
    // CAM-4(a): resolved settings — applied rule overrides (id + keys) and the
    // effective sourceRevision carried from the config overlay.
    expect(json.config.effective).toEqual({
      sourceRevision: 'abc123',
      overrides: [{ ruleId: 'CT-INT-001', keys: ['severity'] }],
    });
  });

  // ── config validation: unknown rules[].status ─────────────────────

  it('config validation rejects unknown rules[].status with UsageError', () => {
    const cfg = join(__dirname, '..', 'tmp', 'phase5-config', 'unknown-status.json');
    mkdirSync(join(__dirname, '..', 'tmp', 'phase5-config'), { recursive: true });
    writeFileSync(cfg, JSON.stringify({ rules: { 'CT-INT-001': { status: 'unknown_value' } } }), 'utf8');
    const code = main(['--test', fixture('case-01-standard-assertion'), '--type', 'UNIT', '--config', cfg]);
    expect(code).toBe(1);
    expect(stderr).toContain("unknown key 'status' for rule 'CT-INT-001'");
  });

  it('config validation rejects unknown rules[].status - generic usage error message', () => {
    const cfg = join(__dirname, '..', 'tmp', 'phase5-config', 'unknown-status.json');
    mkdirSync(join(__dirname, '..', 'tmp', 'phase5-config'), { recursive: true });
    writeFileSync(cfg, JSON.stringify({ rules: { 'CT-INT-001': { status: 'weird' } } }), 'utf8');
    const code = main(['--test', fixture('case-01-standard-assertion'), '--type', 'UNIT', '--config', cfg]);
    expect(code).toBe(1);
    expect(stderr).toContain('invalid --config');
  });

  it('config validation rejects deprecatedSince as an unknown override key', () => {
    // CAM-4(b): status/deprecatedSince are OPERATIONAL RuleMetadata fields
    // validated by registry validateRule; the config overlay has no such keys,
    // so a config that tries to set them is rejected as unknown, never silently
    // ignored (status is pinned above; this pins deprecatedSince).
    const cfg = join(__dirname, '..', 'tmp', 'phase5-config', 'deprecated-since.json');
    mkdirSync(join(__dirname, '..', 'tmp', 'phase5-config'), { recursive: true });
    writeFileSync(cfg, JSON.stringify({ rules: { 'CT-INT-001': { deprecatedSince: '1.0' } } }), 'utf8');
    const code = main(['--test', fixture('case-01-standard-assertion'), '--type', 'UNIT', '--config', cfg]);
    expect(code).toBe(1);
    expect(stderr).toContain("unknown key 'deprecatedSince' for rule 'CT-INT-001'");
  });
});

describe('verdict-semantics guard (CAM-4d): config cannot redefine verdict semantics', () => {
  // CAM-4 acceptance: "configuration cannot silently redefine verdict semantics."
  // A config override may change presentation (severity) and thresholds, but for
  // a fixture whose verdict is stable under the override range, the verdict word
  // must be IDENTICAL with and without --config. Pinned via runAnalysis report.
  it('CT-INT-001 verdict identical with and without a severity-only config override', () => {
    const file = fixture('case-01-standard-assertion');
    const base = { test: file, type: 'unit' as never, rules: ['CT-INT-001'], format: 'json' };
    const cfgDir = join(__dirname, '..', 'tmp', 'phase5-config-guard');
    mkdirSync(cfgDir, { recursive: true });
    const cfg = join(cfgDir, 'severity-only.json');
    writeFileSync(cfg, JSON.stringify({ rules: { 'CT-INT-001': { severity: 'error' } } }), 'utf8');
    const withCfg = runAnalysis({ ...base, config: loadConfig(cfg, ['CT-INT-001']), configPath: cfg });
    const plain = runAnalysis(base);
    const verdict = (r: { report: string }) => JSON.parse(r.report).ruleResults[0].result;
    expect(verdict(withCfg)).toBe(verdict(plain));
    expect(['PASS', 'FAIL', 'INDETERMINATE', 'N/A']).toContain(verdict(plain));
  });
});

function captureStdout(fn: () => unknown): string {
  const lines: string[] = [];
  const prev = console.log;
  console.log = (...args: unknown[]) => {
    lines.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };
  try {
    fn();
  } finally {
    console.log = prev;
  }
  return lines.join('\n');
}

/**
 * T8 (Amendment B): `doctor --json` (env mode) reports the EFFECTIVE `.checktest`
 * log-dir status as `logDir: { path, exists, runCount, lastRunAt }`, built from
 * `readLogStatus(resolveLogRoot())`. Every case points `CHECKTEST_LOG_DIR` at a
 * fresh tmp root so nothing touches the repo. Doctor stays read-only.
 */
describe('doctor --json logDir status (T8, Amendment B)', () => {
  const LOG_FIXTURE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
  const roots: string[] = [];
  const prevLogDir = process.env.CHECKTEST_LOG_DIR;

  function freshRoot(): string {
    const dir = mkdtempSync(join(tmpdir(), 'ct-doctor-logdir-'));
    roots.push(dir);
    return dir;
  }

  afterAll(() => {
    if (prevLogDir === undefined) delete process.env.CHECKTEST_LOG_DIR;
    else process.env.CHECKTEST_LOG_DIR = prevLogDir;
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  it('(a) no .checktest → exists:false, runCount:0, lastRunAt:null, path = effective root + /.checktest', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    const code = main(['doctor', '--json']);
    expect(code).toBe(0);
    expect(report().logDir).toEqual({ path: join(root, '.checktest'), exists: false, runCount: 0, lastRunAt: null });
  });

  it('(b) after one logged run → exists:true, runCount:1, lastRunAt non-null, path = effective root', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    expect(main(['--test', LOG_FIXTURE, '--type', 'UNIT'])).toBe(0);
    stdout = '';
    const code = main(['doctor', '--json']);
    expect(code).toBe(0);
    const json = report();
    expect(json.logDir.exists).toBe(true);
    expect(json.logDir.runCount).toBe(1);
    expect(typeof json.logDir.lastRunAt).toBe('string');
    expect(json.logDir.path).toBe(join(root, '.checktest'));
  });

  it('(c) a second logged run → runCount:2', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    expect(main(['--test', LOG_FIXTURE, '--type', 'UNIT'])).toBe(0);
    expect(main(['--test', LOG_FIXTURE, '--type', 'UNIT'])).toBe(0);
    stdout = '';
    expect(main(['doctor', '--json'])).toBe(0);
    expect(report().logDir.runCount).toBe(2);
  });

  it('(d) a --no-log run does NOT move runCount', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    expect(main(['--test', LOG_FIXTURE, '--type', 'UNIT', '--no-log'])).toBe(0);
    stdout = '';
    expect(main(['doctor', '--json'])).toBe(0);
    const json = report();
    expect(json.logDir.runCount).toBe(0);
    expect(json.logDir.exists).toBe(false);
  });

  it('(e) doctor --json still exits 0 and its existing keys are unchanged', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    const code = main(['doctor', '--json']);
    expect(code).toBe(0);
    const json = report();
    expect(json.kind).toBe('doctor');
    expect(json.mode).toBe('env');
    expect(json.node).toBe(process.version);
    expect(Array.isArray(json.manifests)).toBe(true);
    expect(Array.isArray(json.adapters)).toBe(true);
    expect(json.config).toBeDefined();
    expect(json.supported).toBeDefined();
  });

  it('dispatch mode (doctor --test) is unchanged: no logDir key', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    const code = main(['doctor', '--test', LOG_FIXTURE, '--json']);
    expect(code).toBe(0);
    expect(report().mode).toBe('dispatch');
    expect(report().logDir).toBeUndefined();
  });

  it('doctor creates nothing: no .checktest dir, .gitignore byte-identical (read-only)', () => {
    const root = freshRoot();
    process.env.CHECKTEST_LOG_DIR = root;
    writeFileSync(join(root, '.gitignore'), 'keep/\n', 'utf8');
    expect(main(['doctor', '--json'])).toBe(0);
    expect(existsSync(join(root, '.checktest'))).toBe(false);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toBe('keep/\n');
  });
});

/**
 * WS2: doctor env mode surfaces the bundled agent-skill file as an `agentSkill`
 * probe (present/absent + remediation). Dispatch mode stays untouched.
 */
describe('doctor agentSkill probe (WS2)', () => {
  const SKILL_REL = join('.agents', 'skills', 'using-checktest', 'SKILL.md');
  const tmpRoots: string[] = [];

  function freshTmp(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tmpRoots.push(dir);
    return dir;
  }

  afterAll(() => {
    for (const dir of tmpRoots) rmSync(dir, { recursive: true, force: true });
  });

  it('doctor --json (env mode): agentSkill present with an absolute skill path', () => {
    const code = main(['doctor', '--json']);
    expect(code).toBe(0);
    const json = report();
    expect(json.schemaVersion).toBe('0.6');
    expect(json.agentSkill.status).toBe('present');
    expect(isAbsolute(json.agentSkill.path)).toBe(true);
    expect(json.agentSkill.path.endsWith(SKILL_REL)).toBe(true);
    expect(json.agentSkill.remediation).toBeUndefined();
  });

  it('doctor text mode: output contains the skill path', () => {
    const code = main(['doctor']);
    expect(code).toBe(0);
    const skillPath = join(__dirname, '..', SKILL_REL);
    expect(stdout).toContain(skillPath);
  });

  it('stripped moduleDir (no package.json): reports absent + remediation', () => {
    const stripped = freshTmp('ct-doctor-skill-stripped-');
    const probe = probeAgentSkill(stripped);
    expect(probe.status).toBe('absent');
    expect(probe.path).toBeNull();
    expect(probe.remediation).toMatch(/copy/i);
    expect(probe.remediation).toContain('skills');
  });

  it('package root with package.json but no skill file: reports absent + remediation', () => {
    const root = freshTmp('ct-doctor-skill-nofile-');
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.0.0' }), 'utf8');
    const probe = probeAgentSkill(join(root, 'src'));
    expect(probe.status).toBe('absent');
    expect(probe.path).toBeNull();
    expect(probe.remediation).toContain('.agents/skills/using-checktest/SKILL.md');
  });

  it('derives the package root for both src/ and dist/src/ module layouts', () => {
    const root = freshTmp('ct-doctor-skill-layouts-');
    const expected = join(root, SKILL_REL);
    mkdirSync(join(root, '.agents', 'skills', 'using-checktest'), { recursive: true });
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'dist', 'src'), { recursive: true });
    writeFileSync(expected, '---\nname: using-checktest\n---\n', 'utf8');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '0.0.0' }), 'utf8');

    expect(probeAgentSkill(join(root, 'src'))).toEqual({ status: 'present', path: expected });
    expect(probeAgentSkill(join(root, 'dist', 'src'))).toEqual({ status: 'present', path: expected });
  });

  it('dispatch mode (doctor --test) is unchanged: no agentSkill key', () => {
    const LOG_FIXTURE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
    const code = main(['doctor', '--test', LOG_FIXTURE, '--json']);
    expect(code).toBe(0);
    expect(report().mode).toBe('dispatch');
    expect(report().agentSkill).toBeUndefined();
  });
});
