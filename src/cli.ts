#!/usr/bin/env node
/**
 * CLI entry point (plan task 6; KickOff:179, :224).
 *
 * This module is the CLI dispatcher and contains no evaluation logic: it
 * parses flags, dispatches subcommands, writes stdout/stderr, and maps
 * outcomes to exit codes. The check pipeline (collect → evaluate → serialize)
 * runs through the composed application service
 * (src/application/composition/create-application.ts +
 * src/application/services/check-run.ts):
 *
 *   collectAnalysis(path, declaredType) → AnalysisOutput
 *   evaluateRule(rule, output)          → EvaluationResult (status + finding)
 *   evaluateTests(rule, output)         → TestEvaluation[] (one per scope)
 *   toJson(output, evaluation, scopes)  → string on stdout
 *
 * Exit codes: 2 when NO scope produced a verdict (every evaluation is
 * EvaluationStatus FAILED), 0 when at least one was — for ANY RuleResult,
 * including FAIL, INDETERMINATE and N/A — and 1 on a usage error or a crash. A
 * rule FAIL and an UNSUPPORTED analysis are still successful analyses, reported
 * explicitly in the JSON (`ruleResults` / `analysisStatus`), so they keep exit
 * 0; whether a FAILED test should gate CI is a policy decision above this layer
 * (SPEC:407). Only exit 2 describes a run that produced no verdict at all
 * (SPEC:405).
 *
 * Policy boundary (docs/policy-contract.md; ADR-054): when the explicit
 * --config supplies a top-level `policy` section, the policy layer
 * (src/policy/) is called once at the result/exit boundary and owns the exit
 * decision — BLOCKED → 1, WARNED/CLEAR → 0 — while the report bytes and every
 * rule outcome stay unchanged. With no `policy` config the 0/1/2 mapping above
 * is untouched (policy does not rewrite outcomes).
 *
 * `doctor` (Phase 2a) reuses the same 0/1/2 contract: 0 = diagnostic success,
 * 2 = unresolvable/no-verdict dispatch (e.g. `doctor --test <path>` with no
 * matching adapter), 1 = unknown flag/rule/id (UsageError path). It never runs
 * tests, mutates config, or writes files.
 *
 * stderr is the channel for USAGE and CRASH only. A FAILED test is reported in
 * the JSON — never on stderr — so a machine consumer never has to parse prose.
 *
 * Nothing here is inferred: the declared test type comes from `--type` and is
 * never guessed from the file (plan A3, SPEC:450-458).
 */

import { existsSync } from 'fs';
import { readFileSync } from 'fs';
import { join } from 'path';

import { resolveAdapter } from './adapters/registry';
import { EVIDENCE_ASSERTION_COUNT } from './adapters/typescript/support';
import { createApplication, createDefaultCheckRunner, type ApplicationDependencies } from './application/composition';
import {
  resolveAnalysisAdapter,
  UnsupportedDispatchError,
  type CheckRunOptions,
  type CheckRunner,
} from './application/services';
import { AnalysisOutput, AnalysisStatus, Completeness, TestType } from './core/analysis';
import { CheckTestConfig, loadConfig, UsageError } from './core/config';
import { Availability, Provenance } from './core/evidence';
import { RuleStatus, type RuleMetadata } from './core/rule';
import { EvaluationStatus } from './core/result';
import { REPORT_SCHEMA_VERSION } from './reporters/json';
import { runMutationSandbox, MUTATION_SANDBOX_USAGE } from './sandbox/cli';
import { BaselineError, readAndValidateBaseline } from './baseline';
import { BASELINE_USAGE, runBaseline, type BaselineCheckRun } from './baseline/cli';
import { readLogStatus, resolveLogRoot, writeRunLog } from './runlog';
import type { RuleRegistry } from './rules/registry';

// Single source of truth: package.json. Resolved relative to this module so it
// works under ts-jest (src/), compiled output (dist/src/), and global install:
// the package root is one hop up from src/, two hops up from dist/src/.
function packageRootCandidates(moduleDir: string): string[] {
  return [join(moduleDir, '..'), join(moduleDir, '..', '..')];
}

function readVersion(): string {
  for (const root of packageRootCandidates(__dirname)) {
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  throw new Error('checktest: could not locate package.json to read version');
}

const VERSION = readVersion();

/**
 * Module-load composition (WP-02 task 7): the built-in application the CLI
 * runs against when none is injected. Creating the in-memory registries has no
 * observable effect, so importing this module stays side-effect free. Tests
 * that register synthetic rules compose their own application and pass it to
 * main(argv, application).
 */
const defaultApplication = createApplication();

/** Bind the check pipeline to one composed application. */
function checkRunnerFor(application: ApplicationDependencies): CheckRunner {
  return createDefaultCheckRunner({
    application,
    // E-01 stays open (OQ-4 Branch B): the CLI owns the TSX warning's evidence key.
    assertionEvidenceKey: EVIDENCE_ASSERTION_COUNT,
    version: VERSION,
  });
}

/**
 * The application service reports an unknown adapter id as a plain Error
 * (`Unsupported adapter: <id>`). It maps to the same no-verdict exit-2 bucket
 * as an unresolved dispatch (ADR-034), never the exit-1 crash bucket.
 */
function isUnsupportedAdapterError(error: unknown): error is Error {
  return error instanceof Error && error.message.startsWith('Unsupported adapter: ');
}

/** Bundled agent skill shipped in the npm tarball (package.json `files`). */
const AGENT_SKILL_REL_PATH = join('.agents', 'skills', 'using-checktest', 'SKILL.md');

export interface AgentSkillProbe {
  status: 'present' | 'absent';
  path: string | null;
  remediation?: string;
}

/**
 * Doctor env-mode probe for the bundled agent skill. Reuses readVersion's
 * dual-candidate package-root walk (CJS __dirname — never import.meta).
 */
export function probeAgentSkill(moduleDir: string = __dirname): AgentSkillProbe {
  const root = packageRootCandidates(moduleDir).find((dir) => existsSync(join(dir, 'package.json')));
  const skillPath = root === undefined ? null : join(root, AGENT_SKILL_REL_PATH);
  if (skillPath !== null && existsSync(skillPath)) {
    return { status: 'present', path: skillPath };
  }
  return {
    status: 'absent',
    path: null,
    remediation:
      'Bundled agent skill not found. Copy .agents/skills/using-checktest/SKILL.md into your agent skills directory.',
  };
}

const USAGE = [
  'Usage: checktest [check] --test <path> [--type <TYPE>] [--rule <id>] [--format <fmt>] [--config <path>]',
  '',
  '  --test <path>   test file to analyze (required)',
  '  --type <TYPE>   declared test type: ' + Object.values(TestType).join(' | '),
  '                  (default UNKNOWN; never inferred from the file)',
  '  --adapter <id>  adapter to dispatch with (default: resolved via flag > manifest > extension, ADR-034)',
  '  --framework <name>  declared framework for the analyzed file, beating detection (§10; default: detected; unknown values fail closed as UNSUPPORTED)',
  '  --rule <id>     rule to evaluate (repeatable; default CT-INT-001); DRAFT rules are opt-in via --rule; DEPRECATED rules run by default',
  '  --all-rules     evaluate every ACTIVE registered rule (sugar for repeating --rule); DRAFT rules stay opt-in',
  "  --format <fmt>  report format: 'json' | 'sarif' | 'html' | 'markdown' (default json)",
  '  --baseline <path>  baseline file to compare against (only with --format html|markdown; explicit, no default path, never in json/sarif reports)',
  '  --coverage-report <path>  external Istanbul/c8 coverage report to attach',
  '  --coverage-map <from>=<to>  map analyzed file path to report key (repeatable)',
  '  --per-test-run            mark the coverage report as a single-test-file run (CT-COV-001)',
  '  --per-declaration-coverage attribute per-declaration line_coverage evidence per declaration (Tier 1 numeric under attestation+revision+self-coverage+single-declaration; Tier 2/3 availability UNKNOWN, value undefined; missing != zero); has effect only together with --coverage-report; default off',
  '  --source-revision <rev>   declared revision the coverage report was produced against',
  '  --mutation-report <path>  external Stryker mutation report to attach',
  '  --mutation-source-revision <rev>  declared revision the mutation report was produced against (valid git rev or unknown)',
  '  --jest-report <path>      external Jest --json report to attach (advisory per-declaration flaky signal)',
  '  --jest-source-revision <rev>  declared revision the Jest report was produced against (valid git rev or unknown; advisory only)',
  '  --provenance <path>       write a provenance manifest JSON sidecar to <path> (single path, not repeatable)',
  '  --no-log                  do not write .checktest/ run logs or update .gitignore (default: logging on)',
  '  --log-max <bytes>         cap one run log file; an oversized report is logged as a small stub (default: no cap)',
  '  --log-retention <N>       keep at most N run logs, pruning the oldest after a write (default: unlimited)',
  '  --config <path>           explicit config file (checktest.config.json); no implicit discovery',
  '',
  'Writes the report (JSON by default, SARIF 2.1.0 with --format sarif, an offline',
  'HTML report with --format html, a concise Markdown summary with --format markdown) to',
  'stdout. Exits 0 when the rule was evaluated (any',
  'rule result, including FAIL, and any UNSUPPORTED analysis), 2 when the engine',
  'reached no verdict (including a file that declares no tests), and 1 on a usage',
  'error or a failed run.',
  '',
  'Usage: checktest doctor [--json] [--test <path>] [--adapter <id>] [--config <path>]',
  '',
  '  --json          emit machine-readable JSON (kind: doctor)',
  '  --test <path>   probe adapter dispatch for <path> (prints adapterId/decidedBy/reason)',
  '  --adapter <id>  explicit adapter id for the dispatch probe (unregistered ids fall through)',
  '  --config <path> validate an explicit config file (read-only)',
  '',
  'Exits 0 on diagnostic success, 2 when dispatch is unresolvable, 1 on usage error.',
  '',
  'Usage: checktest explain --rule <id> [--json]',
  '',
  '  --rule <id>   registered rule id to explain (required)',
  '  --json        emit machine-readable JSON (kind: explain)',
  '',
  'Prints the rule meaning, applicability, required evidence, evaluation,',
  'severity, status, rationale, limitations and docsUrl from RuleMetadata.',
  'Exits 0 on success; 1 on a missing or unregistered --rule (usage error).',
  '',
  'Usage: checktest plan --test <path> [--type <TYPE>] [--adapter <id>] [--json]',
  '',
  '  --test <path>   probe which registered ACTIVE rules <path> can satisfy (read-only; no report written)',
  '  --type <TYPE>   declared test type (default UNKNOWN; never inferred from the file)',
  '  --adapter <id>  explicit adapter id for the dispatch probe (unregistered ids fall through)',
  '  --json          emit machine-readable JSON (kind: plan; JSON is the only format)',
  '',
  'Prints the adapter dispatch, a per-rule readiness classification',
  '(source-satisfiable, or missing-external-evidence with the flags each rule',
  'needs), the source-satisfiable rule ids and one advisory suggested check',
  'command. Runs no evaluations. Exits 0 on success (including zero ACTIVE',
  'rules), 2 when dispatch is unresolvable (JSON payload still written), 1 on',
  'usage error.',
  '',
  'Usage: checktest mutation-sandbox init [--dir <path>] [--json]',
  '',
  '  init           create a gitignored sandbox dir + prepped Stryker config',
  '  --dir <path>   target repository root (default: current working directory)',
  '  --json         emit machine-readable JSON (kind: mutation-sandbox)',
  '',
  'Prepares a safe working area for external Stryker mutation testing. CheckTest',
  'never runs Stryker. Exits 0 on success, 1 on usage error.',
  '',
  BASELINE_USAGE,
].join('\n');

/** Report formats. JSON stays the default and byte-unchanged; SARIF is additive. */
const FORMAT_JSON = 'json';
const FORMAT_SARIF = 'sarif';
const FORMAT_HTML = 'html';
const FORMAT_MARKDOWN = 'markdown';
const FORMATS: readonly string[] = [FORMAT_JSON, FORMAT_SARIF, FORMAT_HTML, FORMAT_MARKDOWN];

/**
 * Plan-own payload version (council Q4, 2026-12-08). `REPORT_SCHEMA_VERSION`
 * 0.5 stays report-only (check/doctor/explain); plan is a probe, not a report.
 */
const PLAN_SCHEMA_VERSION = '1.0';

/** Check options (defined with the pipeline in check-run.ts). */
export type Options = CheckRunOptions;

/**
 * The default --rule when none is named: the first rule in the composed
 * registry (CT-INT-001 in the built-in registry, registration order).
 */
function defaultRuleId(rules: RuleRegistry): string {
  const first = rules.allRules()[0];
  if (first === undefined) {
    throw new UsageError('no registered rules; cannot determine the default --rule');
  }
  return first.id;
}

/**
 * Config whitelist: every composed rule id except CT-EXC-001, which the
 * historical literal whitelist omitted (9 ids, same order as registration).
 */
function configurableRuleIds(rules: RuleRegistry): string[] {
  return rules
    .allRules()
    .map((rule) => rule.id)
    .filter((id) => id !== 'CT-EXC-001');
}

/** A flag was wrong. Distinguished from a crash so usage is shown, not a stack.
 * Re-exported from the config layer (SP4.1) so a single UsageError travels
 * through both surfaces. */
export { UsageError };

function isValidGitRevision(value: string): boolean {
  if (value === 'unknown') return true;
  // Full or abbreviated SHA.
  if (/^[0-9a-fA-F]{7,40}$/.test(value)) return true;
  // Tag / ref name: conservative refname shape (no whitespace, no '..').
  if (/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value) && !value.includes('..')) return true;
  return false;
}

function expandAllRules(options: Options, rules: RuleRegistry): void {
  for (const r of rules.allRules()) {
    if (r.status === 'active' && !options.rules.includes(r.id)) {
      options.rules.push(r.id);
    }
  }
  options.ruleExplicit = true;
}

/**
 * Apply a value-less boolean flag; returns true when it was handled. This runs
 * BEFORE the missing-value guard in parseArgs, so a value-less flag consumes
 * only its own token. The check order matches the historical inline sequence.
 */
function handleValueLessFlag(flag: string, options: Options, rules: RuleRegistry): boolean {
  if (flag === '--per-test-run') {
    options.perTestRun = true;
    return true;
  }
  if (flag === '--per-declaration-coverage') {
    options.perDeclarationCoverage = true;
    return true;
  }
  if (flag === '--all-rules') {
    expandAllRules(options, rules);
    return true;
  }
  if (flag === '--no-log') {
    options.noLog = true;
    return true;
  }
  return false;
}

/**
 * Validate a declared-revision value shared by --mutation-source-revision and
 * --jest-source-revision. Interpolating the flag name keeps each error message
 * byte-identical to the former per-case throw.
 */
function parseDeclaredRevision(flag: string, value: string): string {
  if (!isValidGitRevision(value)) {
    throw new UsageError(`invalid ${flag} '${value}'; expected a git revision (SHA or tag) or 'unknown'`);
  }
  return value;
}

/**
 * Validate a positive-integer value shared by --log-max and --log-retention.
 * Interpolating the flag name keeps each error message byte-identical.
 */
function parsePositiveInt(flag: string, value: string): number {
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`invalid ${flag} '${value}'; expected a positive integer`);
  }
  return Number(value);
}

/**
 * Post-loop invariants: --test is required, and an omitted --rule defaults to
 * CT-INT-001 (as an implicit default, so ruleExplicit stays false).
 */
function finalizeOptions(options: Options, rules: RuleRegistry): void {
  if (options.test === '') {
    throw new UsageError('--test <path> is required');
  }
  if (options.rules.length === 0) {
    options.rules = [defaultRuleId(rules)];
    options.ruleExplicit = false;
  }
  if (options.baselinePath !== undefined) {
    // P6.4 (D-20261218-6): comparison is view-only (html/markdown). The JSON
    // and SARIF envelopes never carry baseline data (baseline contract §1).
    if (options.format !== FORMAT_HTML && options.format !== FORMAT_MARKDOWN) {
      throw new UsageError(
        "'--baseline' requires --format html or markdown; the json and sarif report envelopes never carry baseline comparison data",
      );
    }
    try {
      options.baseline = readAndValidateBaseline(options.baselinePath).baseline;
    } catch (error) {
      if (error instanceof BaselineError) throw new UsageError(error.message);
      throw error;
    }
  }
}

function parseArgs(argv: readonly string[], rules: RuleRegistry): Options {
  const options: Options = {
    test: '',
    type: TestType.UNKNOWN,
    rules: [],
    format: FORMAT_JSON,
    coverageMap: [],
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    // Value-less flags: handled BEFORE the missing-value guard below,
    // and `continue` advances past this token only.
    if (handleValueLessFlag(flag, options, rules)) {
      continue;
    }
    // Every supported flag is `--name value`, so a missing value is detected
    // here rather than silently consuming the next flag as a path.
    const value = argv[i + 1];
    if (value === undefined) {
      throw new UsageError(`missing value for '${flag}'`);
    }

    switch (flag) {
      case '--test':
        options.test = value;
        break;
      case '--type':
        if (!isTestType(value)) {
          throw new UsageError(`invalid --type '${value}'; expected one of: ${Object.values(TestType).join(', ')}`);
        }
        options.type = value;
        break;
      case '--rule':
        if (rules.getRule(value) === undefined) {
          throw new UsageError(
            `unknown --rule '${value}'; expected one of registered rules (use --rule CT-INT-001 default)`,
          );
        }
        if (!options.rules.includes(value)) {
          options.rules.push(value);
        }
        options.ruleExplicit = true;
        break;
      case '--config':
        options.configPath = value;
        options.config = loadConfig(
          value,
          configurableRuleIds(rules),
          rules.localDecisionRuleIds(),
          rules.thresholdsInertRuleIds(),
        );
        break;
      case '--format':
        if (!FORMATS.includes(value)) {
          throw new UsageError(`unsupported --format '${value}'; expected one of: ${FORMATS.join(', ')}`);
        }
        options.format = value;
        break;
      case '--baseline':
        if (value === '') {
          throw new UsageError('missing value for --baseline');
        }
        options.baselinePath = value;
        break;
      case '--coverage-report':
        options.coverageReport = value;
        break;
      case '--coverage-map':
        if (!value.includes('=')) {
          throw new UsageError(`invalid --coverage-map '${value}'; expected '<from>=<to>'`);
        }
        // `coverageMap` is initialized to [] in this function's options literal.
        options.coverageMap!.push(value);
        break;
      case '--source-revision':
        options.sourceRevision = value;
        break;
      case '--mutation-report':
        options.mutationReport = value;
        break;
      case '--mutation-source-revision':
        options.mutationSourceRevision = parseDeclaredRevision(flag, value);
        break;
      case '--jest-report':
        options.jestReport = value;
        break;
      case '--jest-source-revision':
        options.jestSourceRevision = parseDeclaredRevision(flag, value);
        break;
      case '--adapter':
        // No id validation here: an unregistered id falls through to the
        // structural layers inside resolveAdapter (registry.ts:84-91), so the
        // registry keeps the single truth about what counts as matchable.
        options.adapter = value;
        break;
      case '--framework':
        // No value validation here either: the adapter keeps the single truth
        // about supported frameworks (same posture as --adapter above), and an
        // unknown declared value fails closed at the collector's existing
        // unsupported-framework path (§10 declared override, P2-12).
        options.framework = value;
        break;
      case '--provenance':
        if (value === '') {
          throw new UsageError('missing value for --provenance');
        }
        options.provenancePath = value;
        break;
      case '--log-max':
        options.logMax = parsePositiveInt(flag, value);
        break;
      case '--log-retention':
        options.logRetention = parsePositiveInt(flag, value);
        break;
      default:
        throw new UsageError(`unknown argument '${flag}'`);
    }
    i += 1;
  }

  finalizeOptions(options, rules);
  return options;
}

function isTestType(value: string): value is TestType {
  return (Object.values(TestType) as string[]).includes(value);
}

/**
 * Phase 2a (task 7): read-only environment/project diagnostics. Never runs
 * tests, never mutates config, never writes files. Dispatch probe reuses the
 * pure resolveAdapter from src/adapters/registry.ts.
 *
 * @returns process exit code (0 = diagnostic success, 2 = unresolvable dispatch,
 *   1 = usage error)
 */
interface DoctorArgs {
  json: boolean;
  testPath?: string;
  configPath?: string;
  adapter?: string;
}

function parseDoctorArgs(args: readonly string[]): DoctorArgs {
  let json = false;
  let testPath: string | undefined;
  let configPath: string | undefined;
  let adapter: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag === '--help' || flag === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (flag === '--version') {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    }
    if (flag !== '--test' && flag !== '--config' && flag !== '--adapter') {
      throw new UsageError(`unknown argument '${flag}'`);
    }
    const value = args[i + 1];
    if (value === undefined) {
      throw new UsageError(`missing value for '${flag}'`);
    }
    if (flag === '--test') {
      testPath = value;
    } else if (flag === '--config') {
      configPath = value;
    } else {
      // No id validation here, mirroring check's --adapter parse: an
      // unregistered id falls through to the structural layers inside
      // resolveAdapter (src/adapters/registry.ts:90-93).
      adapter = value;
    }
    i += 1;
  }
  return { json, testPath, configPath, adapter };
}

function runDoctorDispatch(
  application: ApplicationDependencies,
  testPath: string,
  json: boolean,
  adapter?: string,
): number {
  // ADR-034 precedence (flag > manifest > extension): thread the explicit id
  // through the SAME resolveAdapter call shape as check. An unregistered id
  // falls through the structural layers — never a fake success.
  let resolution = resolveAdapter(
    testPath,
    { adapter },
    { manifestExists: (name) => existsSync(name) },
    application.adapters,
  );
  if (!existsSync(testPath)) {
    resolution = { adapterId: null, decidedBy: 'unsupported', reason: 'no adapter matched' };
  }
  const payload = {
    kind: 'doctor',
    schemaVersion: REPORT_SCHEMA_VERSION,
    mode: 'dispatch',
    requestedAdapter: adapter ?? null,
    adapterId: resolution.adapterId,
    decidedBy: resolution.decidedBy,
    reason: resolution.reason,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const verdict =
      resolution.adapterId === null || resolution.decidedBy === 'unsupported' ? 'no adapter matched' : 'resolved';
    // Show requested vs resolved only when they differ (an unregistered id
    // fell through, or the missing-file override applied).
    const requestedLine = adapter !== undefined && adapter !== resolution.adapterId ? `Requested: ${adapter}\n` : '';
    process.stdout.write(
      `checktest doctor (dispatch)\nTest: ${testPath}\n${requestedLine}Adapter: ${resolution.adapterId ?? 'none'} (${resolution.decidedBy}) ${verdict}\n`,
    );
  }
  if (resolution.adapterId === null || resolution.decidedBy === 'unsupported') {
    return 2;
  }
  return 0;
}

function runDoctorEnv(application: ApplicationDependencies, configPath: string | undefined, json: boolean): number {
  let configStatus: 'not-supplied' | 'valid' = 'not-supplied';
  let loaded: CheckTestConfig | undefined;
  if (configPath !== undefined) {
    loaded = loadConfig(
      configPath,
      configurableRuleIds(application.rules),
      application.rules.localDecisionRuleIds(),
      application.rules.thresholdsInertRuleIds(),
    );
    configStatus = 'valid';
  }
  // CAM-4(a): effective-settings inspection. Doctor surfaces the RESOLVED config
  // surface — declared source revision and the rule ids + override keys actually
  // applied — so a user can confirm a per-invocation overlay without running a
  // check. Absent config resolves to a null revision and no overrides.
  const effective = {
    sourceRevision: loaded?.sourceRevision ?? null,
    overrides: Object.entries(loaded?.rules ?? {}).map(([ruleId, override]) => ({
      ruleId,
      keys: Object.keys(override),
    })),
  };

  const manifestNames = ['package.json', 'pyproject.toml', 'setup.py', 'requirements.txt'];
  const manifests = manifestNames.map((name) => ({ name, present: existsSync(name) }));

  const adapters = application.adapters.list().map((adapter) => ({
    id: adapter.id,
    version: adapter.version,
    language: adapter.language,
    extensions: [...adapter.extensions],
    manifestSignatures: [...adapter.manifestSignatures],
    providerHints: [...adapter.providerHints],
    capabilities: {
      frameworks: [...adapter.capabilities.frameworks],
      assertionForms: [...adapter.capabilities.assertionForms],
    },
  }));

  // T8 (Amendment B): report the EFFECTIVE `.checktest` log-dir status. Built
  // from the SAME log root the check path writes to (CHECKTEST_LOG_DIR aware).
  // Read-only: readLogStatus only reads the index and degrades to a not-present
  // status on any error, so doctor never fails on a missing/unreadable log dir.
  const logDir = readLogStatus(resolveLogRoot());
  // WS2: report the bundled agent-skill file (present path / absent + remediation).
  const agentSkill = probeAgentSkill();

  const payload = {
    kind: 'doctor',
    schemaVersion: REPORT_SCHEMA_VERSION,
    mode: 'env',
    node: process.version,
    manifests,
    adapters,
    logDir,
    agentSkill,
    config: {
      supplied: configPath !== undefined,
      status: configStatus,
      ...(configPath !== undefined ? { path: configPath } : {}),
      effective,
    },
    supported: {
      extensions: adapters.flatMap((a) => a.extensions),
      frameworks: adapters.flatMap((a) => a.capabilities.frameworks),
    },
  };

  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    const lines: string[] = [];
    lines.push('checktest doctor');
    lines.push(`Node: ${process.version}`);
    lines.push('Manifests:');
    for (const m of manifests) {
      lines.push(`  ${m.name}: ${m.present ? 'present' : 'absent'}`);
    }
    lines.push('Adapters:');
    for (const a of adapters) {
      lines.push(`  ${a.id} ${a.version} (${a.extensions.join(', ')}) hints: ${a.providerHints.join(', ')}`);
    }
    if (logDir.exists) {
      lines.push(`Run log: ${logDir.path} (${logDir.runCount} run${logDir.runCount === 1 ? '' : 's'})`);
    } else {
      lines.push(`Run log: ${logDir.path} (none yet)`);
    }
    lines.push(
      agentSkill.status === 'present'
        ? `Agent skill: ${agentSkill.path}`
        : `Agent skill: absent (${agentSkill.remediation})`,
    );
    lines.push(`Config: ${configStatus === 'valid' ? 'valid' : 'not supplied (validity checked only with --config)'}`);
    lines.push(`Effective source revision: ${effective.sourceRevision ?? 'none'}`);
    if (effective.overrides.length > 0) {
      lines.push('Applied rule overrides:');
      for (const o of effective.overrides) {
        lines.push(`  ${o.ruleId}: ${o.keys.join(', ')}`);
      }
    } else {
      lines.push('Applied rule overrides: none');
    }
    lines.push(`Supported extensions: ${payload.supported.extensions.join(', ')}`);
    lines.push(`Supported frameworks: ${payload.supported.frameworks.join(', ')}`);
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return 0;
}

function runDoctor(args: readonly string[], application: ApplicationDependencies): number {
  let parsed: DoctorArgs;
  try {
    parsed = parseDoctorArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }
  try {
    if (parsed.testPath !== undefined) {
      return runDoctorDispatch(application, parsed.testPath, parsed.json, parsed.adapter);
    }
    return runDoctorEnv(application, parsed.configPath, parsed.json);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }
}

/**
 * Phase 2b (task 8): explain a registered rule from its RuleMetadata.
 *
 * @returns process exit code (0 = explained, 1 = usage error: missing or
 *   unregistered --rule). There is no exit-2 case for explain.
 */
interface ExplainArgs {
  json: boolean;
  rule?: string;
}

function parseExplainArgs(args: readonly string[]): ExplainArgs {
  let json = false;
  let rule: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag === '--help' || flag === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (flag === '--version') {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    }
    if (flag !== '--rule') {
      throw new UsageError(`unknown argument '${flag}'`);
    }
    const value = args[i + 1];
    if (value === undefined) {
      throw new UsageError(`missing value for '${flag}'`);
    }
    rule = value;
    i += 1;
  }
  return { json, rule };
}

function runExplain(args: readonly string[], application: ApplicationDependencies): number {
  let parsed: ExplainArgs;
  try {
    parsed = parseExplainArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }
  if (parsed.rule === undefined) {
    process.stderr.write(`checktest: --rule <id> is required for explain\n\n${USAGE}\n`);
    return 1;
  }
  const rule = application.rules.getRule(parsed.rule);
  if (rule === undefined) {
    const registered = application.rules
      .allRules()
      .map((r) => r.id)
      .join(', ');
    process.stderr.write(
      `checktest: unknown or unregistered rule '${parsed.rule}'; registered rules: ${registered}\n\n${USAGE}\n`,
    );
    return 1;
  }

  const payload = {
    kind: 'explain',
    schemaVersion: REPORT_SCHEMA_VERSION,
    id: rule.id,
    name: rule.name,
    category: rule.category,
    description: rule.description,
    applies_to: rule.applies_to,
    required_evidence: rule.required_evidence,
    analysis_scope: rule.analysis_scope,
    minimum_evidence_completeness: rule.minimum_evidence_completeness,
    unknown_evidence_policy: rule.unknown_evidence_policy,
    conflicting_evidence_policy: rule.conflicting_evidence_policy,
    evaluation: rule.evaluation,
    severity: rule.severity,
    status: rule.status,
    ...(rule.deprecatedSince !== undefined ? { deprecatedSince: rule.deprecatedSince } : {}),
    ...(rule.rationale !== undefined ? { rationale: rule.rationale } : {}),
    ...(rule.limitations !== undefined ? { limitations: rule.limitations } : {}),
    ...(rule.docsUrl !== undefined ? { docsUrl: rule.docsUrl } : {}),
    ...(rule.thresholds_inert !== undefined ? { thresholds_inert: rule.thresholds_inert } : {}),
  };

  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }

  const lines: string[] = [];
  lines.push(`checktest explain: ${rule.id}`);
  lines.push(`Name: ${rule.name}`);
  lines.push(`Category: ${rule.category}`);
  lines.push(`Description: ${rule.description}`);
  lines.push(`Applies to: ${rule.applies_to.join(', ')}`);
  lines.push(`Required evidence: ${rule.required_evidence.join(', ')}`);
  lines.push(`Analysis scope: ${rule.analysis_scope}`);
  lines.push(`Minimum evidence completeness: ${rule.minimum_evidence_completeness}`);
  lines.push(`Unknown evidence policy: ${rule.unknown_evidence_policy}`);
  lines.push(`Conflicting evidence policy: ${rule.conflicting_evidence_policy}`);
  lines.push(`Evaluation:`);
  lines.push(`  Metric: ${rule.evaluation.metric}`);
  lines.push(`  Pass at least: ${rule.evaluation.pass_at_least}`);
  lines.push(`  Fail at most: ${rule.evaluation.fail_at_most}`);
  lines.push(`Severity: ${rule.severity}`);
  lines.push(`Status: ${rule.status}`);
  if (rule.deprecatedSince !== undefined) lines.push(`Deprecated since: ${rule.deprecatedSince}`);
  if (rule.rationale !== undefined) lines.push(`Rationale: ${rule.rationale}`);
  if (rule.limitations !== undefined) lines.push(`Limitations: ${rule.limitations}`);
  if (rule.docsUrl !== undefined) lines.push(`Docs URL: ${rule.docsUrl}`);
  if (rule.thresholds_inert !== undefined) lines.push(`Thresholds inert: ${rule.thresholds_inert}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}

/**
 * Layer 2 (plan tasks 2-4): read-only `plan` probe. For one target test file it
 * reports which registered ACTIVE rules the collected analysis can satisfy from
 * source alone and which need an external evidence report, plus one advisory
 * `checktest check` command. It runs NO rule evaluation, writes NO report,
 * provenance or run log, and never executes `check` itself.
 */
interface PlanArgs {
  /** Accepted explicitly; JSON is the only plan format, so it is informational. */
  json: boolean;
  testPath: string;
  adapter?: string;
  type: TestType;
}

function parsePlanArgs(args: readonly string[]): PlanArgs {
  let json = false;
  let testPath: string | undefined;
  let adapter: string | undefined;
  let type: TestType = TestType.UNKNOWN;
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (flag === '--json') {
      json = true;
      continue;
    }
    if (flag === '--help' || flag === '-h') {
      process.stdout.write(`${USAGE}\n`);
      process.exit(0);
    }
    if (flag === '--version') {
      process.stdout.write(`${VERSION}\n`);
      process.exit(0);
    }
    if (flag !== '--test' && flag !== '--adapter' && flag !== '--type') {
      throw new UsageError(`unknown argument '${flag}'`);
    }
    const value = args[i + 1];
    if (value === undefined) {
      throw new UsageError(`missing value '${flag}'`);
    }
    if (flag === '--test') {
      testPath = value;
    } else if (flag === '--type') {
      // Caller-declared only; never inferred from the file name (A3).
      if (!isTestType(value)) {
        throw new UsageError(`invalid --type '${value}'; expected one of: ${Object.values(TestType).join(', ')}`);
      }
      type = value;
    } else {
      // No id validation: an unregistered id falls through the structural
      // layers inside resolveAdapter, mirroring doctor's --adapter.
      adapter = value;
    }
    i += 1;
  }
  if (testPath === undefined) {
    throw new UsageError('--test <path> required');
  }
  return { json, testPath, adapter, type };
}

interface PlanRuleEntry {
  id: string;
  applies_to: RuleMetadata['applies_to'];
  required_evidence: RuleMetadata['required_evidence'];
  readiness: 'source-satisfiable' | 'missing-external-evidence';
  /** External check flag for EACH required evidence item not derivable from source (plural). */
  requiredFlags: string[];
}

/**
 * Evidence types only an attached external report can supply, and the check
 * flag that attaches it. The RULE list is derived from the registry at runtime;
 * this evidence->flag vocabulary is the one static fact the analysis cannot
 * expose (a record carries availability/provenance, never which flag produced
 * it). requiredFlags is plural: CT-FRESH-001 needs both entries.
 */
const EXTERNAL_EVIDENCE_FLAGS: Readonly<Record<string, string>> = {
  line_coverage: '--coverage-report',
  mutation_score: '--mutation-report',
};

/** True when the collected analysis already holds a source-derived, decided record. */
function evidenceFromSource(analysis: AnalysisOutput, evidence: string): boolean {
  const record = analysis.evidence[evidence];
  return (
    record !== undefined && record.provenance !== Provenance.EXTERNAL && record.availability !== Availability.UNKNOWN
  );
}

function planRuleEntry(rule: RuleMetadata, analysis: AnalysisOutput): PlanRuleEntry {
  const requiredFlags: string[] = [];
  for (const evidence of rule.required_evidence) {
    const flag = EXTERNAL_EVIDENCE_FLAGS[evidence];
    if (flag !== undefined && !evidenceFromSource(analysis, evidence) && !requiredFlags.includes(flag)) {
      requiredFlags.push(flag);
    }
  }
  return {
    id: rule.id,
    applies_to: rule.applies_to,
    required_evidence: rule.required_evidence,
    readiness: requiredFlags.length === 0 ? 'source-satisfiable' : 'missing-external-evidence',
    requiredFlags,
  };
}

/** Advisory `checktest check` command (binary form) for the source-satisfiable ids. */
function suggestedCheckCommand(testPath: string, declaredType: TestType, ruleIds: readonly string[]): string {
  const parts = ['checktest', 'check', '--test', testPath];
  if (declaredType !== TestType.UNKNOWN) parts.push('--type', declaredType);
  for (const id of ruleIds) parts.push('--rule', id);
  return parts.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' ');
}

function planPayload(
  testPath: string,
  declaredType: TestType,
  dispatch: { adapterId: string | null; decidedBy: string; reason: string | null },
  analysis: AnalysisOutput | undefined,
  activeRules: readonly RuleMetadata[],
): Record<string, unknown> {
  const base = {
    kind: 'plan',
    schemaVersion: PLAN_SCHEMA_VERSION,
    dispatch,
    test: { file: testPath, declaredType },
  };
  // No analysis (unresolvable dispatch): the dispatch is the whole finding.
  if (analysis === undefined) {
    return { ...base, rules: [] };
  }
  const rules = activeRules.map((rule) => planRuleEntry(rule, analysis));
  const satisfiableRuleIds = rules.filter((entry) => entry.readiness === 'source-satisfiable').map((entry) => entry.id);
  const declarations = (analysis.tests ?? []).map((scope) => ({
    id: scope.test.id,
    name: scope.test.name,
    line: scope.test.line,
    declaration: scope.test.declaration,
  }));
  return {
    ...base,
    analysis: { status: analysis.analysis.status, completeness: analysis.analysis.completeness },
    declarations: { count: declarations.length, items: declarations },
    rules,
    satisfiableRuleIds,
    ...(satisfiableRuleIds.length > 0
      ? {
          suggestedCommand: suggestedCheckCommand(testPath, declaredType, satisfiableRuleIds),
          advisory: 'suggestedCommand is advisory; plan runs no evaluations and writes no report',
        }
      : {}),
  };
}

function runPlan(args: readonly string[], application: ApplicationDependencies): number {
  let parsed: PlanArgs;
  try {
    parsed = parsePlanArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }

  const unsupported = { adapterId: null, decidedBy: 'unsupported', reason: 'no adapter matched' } as const;
  // Mirror doctor: a missing file is an unresolvable dispatch (exit 2), never a
  // collected FAILED envelope pretending the path was analyzed.
  if (!existsSync(parsed.testPath)) {
    process.stdout.write(
      `${JSON.stringify(planPayload(parsed.testPath, parsed.type, unsupported, undefined, []), null, 2)}\n`,
    );
    return 2;
  }

  // Plan never attaches external evidence: readiness is judged on the collected
  // analysis alone, and unknown-arg exit 1 is the honest contract for those flags.
  let resolution: { adapterId: string | null; decidedBy: string; reason: string | null };
  let analysis: AnalysisOutput;
  try {
    const resolved = resolveAnalysisAdapter(application.adapters, parsed.testPath, parsed.adapter);
    resolution = resolved.resolution;
    analysis = application.service.collectAnalysis({
      testPath: parsed.testPath,
      adapterId: resolved.adapterId,
      adapterOptions: { declaredType: parsed.type },
    });
  } catch (error) {
    if (error instanceof UnsupportedDispatchError) {
      // Council Q2: exit 2 = unresolvable dispatch ONLY, and the JSON payload is
      // written to stdout BEFORE the return so a piped consumer always parses.
      process.stdout.write(
        `${JSON.stringify(planPayload(parsed.testPath, parsed.type, unsupported, undefined, []), null, 2)}\n`,
      );
      return 2;
    }
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }

  // Runtime-derived, never a hardcoded rule list: ACTIVE only, mirroring
  // expandAllRules (DRAFT excluded; DEPRECATED excluded from plan readiness).
  const activeRules = application.rules.allRules().filter((rule) => rule.status === RuleStatus.ACTIVE);
  if (activeRules.length === 0) {
    process.stderr.write('checktest: no ACTIVE registered rules; plan is empty\n');
  }
  process.stdout.write(
    `${JSON.stringify(planPayload(parsed.testPath, parsed.type, resolution, analysis, activeRules), null, 2)}\n`,
  );
  return 0;
}

/**
 * Analysis seam for the `baseline` subcommands (P3.2): runs the same check
 * pipeline for the check-style flags a baseline command accepts, always as
 * JSON with no run log and no provenance sidecar — baseline validate/compare
 * must create no side-effect files, and baseline writes must be the only
 * filesystem effect. Usage problems propagate as UsageError (exit 1); an
 * unsupported dispatch is an operational failure (BaselineError, exit 2).
 */
function runCheckForBaseline(
  checkArgv: readonly string[],
  application: ApplicationDependencies,
  runner: CheckRunner,
): { report: string; rules: string[] } {
  const options = parseArgs(checkArgv, application.rules);
  const baseRule = application.rules.getRule(options.rules[0]);
  if (baseRule === undefined) {
    throw new UsageError(`unknown --rule '${options.rules[0]}'`);
  }
  const configOverride = options.config?.rules?.[baseRule.id];
  if (configOverride?.enabled === false) {
    throw new UsageError(`rule '${baseRule.id}' is disabled by config`);
  }
  const baselineOptions: Options = {
    ...options,
    format: FORMAT_JSON,
    noLog: true,
    provenancePath: undefined,
  };
  try {
    const result = runner(baselineOptions);
    return { report: result.report, rules: [...baselineOptions.rules] };
  } catch (error) {
    if (error instanceof UnsupportedDispatchError || isUnsupportedAdapterError(error)) {
      throw new BaselineError((error as Error).message);
    }
    throw error;
  }
}

/** `--log-max` / `--log-retention` as a runlog limits object; both omitted = unlimited. */
function logLimits(options: Options): { maxBytes?: number; retention?: number } {
  return { maxBytes: options.logMax, retention: options.logRetention };
}

/**
 * Run one analysis and write its report.
 *
 * @param argv         CLI arguments (flags or a leading subcommand).
 * @param application  Composed application to run against; defaults to the
 *   built-in composition. Tests that register synthetic rules pass their own.
 * @returns the process exit code (0 = at least one scope reached a verdict,
 *   1 = usage error or crash, 2 = no scope reached a verdict)
 */
export function main(argv: readonly string[], application: ApplicationDependencies = defaultApplication): number {
  // The built-in rules are registered by the composition root (WP-02 task 7);
  // importing this module has no observable behaviour.
  const runner = checkRunnerFor(application);

  // Allow a leading 'check' subcommand (npm global usage) without changing
  // the flat flag contract: 'checktest check ...' ≡ 'checktest ...'.
  let args = argv;
  if (args[0] === 'check') {
    args = args.slice(1);
  }

  // Leading subcommand families, handled before parseArgs (which requires
  // --test) and before the no-args guard. `args[0]` is undefined on empty argv,
  // so no length guard is needed. Logic lives in the owning modules; this
  // switch is dispatch only.
  switch (args[0]) {
    case 'doctor': // Phase 2a — read-only diagnostics
      return runDoctor(args.slice(1), application);
    case 'explain': // Phase 2b — rule metadata
      return runExplain(args.slice(1), application);
    case 'plan': // Layer 2 — read-only rule-readiness probe
      return runPlan(args.slice(1), application);
    case 'mutation-sandbox': // U8 — external Stryker working area
      return runMutationSandbox(args.slice(1));
    case 'baseline': // Phase 3 (P3.2) — create/validate/compare/update (docs/baseline-contract.md §2)
      return runBaseline(args.slice(1), {
        version: VERSION,
        adapters: application.adapters,
        rules: application.rules,
        runCheck: (checkArgv) => runCheckForBaseline(checkArgv, application, runner),
      });
  }

  if (args.length === 0) {
    process.stderr.write(`checktest: --test <path> is required\n\n${USAGE}\n`);
    return 1;
  }

  // Early, no-args-required flags handled before parseArgs (which requires --test).
  if (args.includes('--version')) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (args.includes('--help') || args.includes('-h')) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }

  let options: Options;
  try {
    options = parseArgs(args, application.rules);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }

  const ruleId = options.rules[0];
  const baseRule = application.rules.getRule(ruleId);
  if (baseRule === undefined) {
    process.stderr.write(`checktest: unknown --rule '${ruleId}'\n\n${USAGE}\n`);
    return 1;
  }
  const configOverride = options.config?.rules?.[baseRule.id];
  if (configOverride?.enabled === false) {
    process.stderr.write(`checktest: rule '${baseRule.id}' is disabled by config\n\n${USAGE}\n`);
    return 1;
  }

  try {
    const result = runner(options);
    process.stdout.write(`${result.report}\n`);
    // T6 (owner ruling O2, 2026-11-22): the warning is human-readable stderr
    // only — the report envelope and its FAILED classification are unchanged.
    if (result.warning !== undefined) process.stderr.write(`${result.warning}\n`);
    return result.exitCode;
  } catch (error) {
    if (error instanceof UnsupportedDispatchError || isUnsupportedAdapterError(error)) {
      // ADR-034: dispatch found no adapter → no analysis at all → the same
      // "no verdict" bucket as an all-FAILED run (exit 2), not a usage error.
      process.stderr.write(`checktest: ${error.message}\n`);
      if (options.format === FORMAT_JSON) {
        // UNIT 5: stable no-verdict envelope on stdout. JSON is the DEFAULT
        // format (check has no --json flag), so a machine consumer piping
        // stdout always gets parseable JSON — never an empty stream it must
        // special-case. Additive-only: this path emitted NO stdout before, so
        // every existing report stays byte-identical.
        //
        // POLICY — schemaVersion 0.6 additive-only (ADR-049; 0.5-era policy docs/product-contract.md:82-88):
        //   "Version 0.5 adds OPTIONAL `adapter`/`decidedBy` envelope fields;
        //    additive only, nothing removed or renamed"
        //   "Bumped only when report shape changes meaningfully, never per run"
        // A new payload on a previously-empty path removes/renames nothing.
        //
        // No adapter → no analysis → evaluationStatus FAILED ("A required
        // analysis step failed — the rule was not evaluated",
        // src/core/result.ts:36-41) and completeness NOT_APPLICABLE
        // (src/core/analysis.ts:20-25). No invented rule verdicts:
        // ruleResults/testResults empty, summary zeroed with the SAME field
        // names as the reporter's summarize() (src/reporters/json.ts:234-241).
        // `kind` follows the doctor/explain machine-payload convention.
        //
        // SARIF path deliberately UNCHANGED: no envelope, stderr prose + exit 2
        // only (stdout stays empty, as before). Documented in README Exit Codes.
        const envelope = {
          kind: 'check',
          schemaVersion: REPORT_SCHEMA_VERSION,
          analysisStatus: AnalysisStatus.UNSUPPORTED,
          evaluationStatus: EvaluationStatus.FAILED,
          completeness: Completeness.NOT_APPLICABLE,
          reasonCode: 'NO_ADAPTER_MATCHED',
          reason:
            `no adapter matched for ${options.test}; ` +
            `run 'checktest doctor --test ${options.test}' to inspect dispatch, or force an adapter with --adapter <id>`,
          test: { file: options.test },
          ruleResults: [],
          testResults: [],
          summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
        };
        // Reuse ONE serialization of the envelope for BOTH the log file and
        // stdout (Amendment A: byte-identity is asserted by test, not assumed).
        const envelopeJson = JSON.stringify(envelope, null, 2);
        if (options.noLog !== true) {
          const logWarning = writeRunLog(
            resolveLogRoot(),
            envelopeJson,
            {
              test: options.test,
              rules: options.rules,
              exitCode: 2,
              analysisStatus: envelope.analysisStatus,
              evaluationStatus: envelope.evaluationStatus,
              completeness: envelope.completeness,
              adapter: null,
              reasonCode: envelope.reasonCode,
              summary: envelope.summary,
            },
            logLimits(options),
          );
          if (logWarning !== undefined) process.stderr.write(`${logWarning}\n`);
        }
        process.stdout.write(`${envelopeJson}\n`);
      }
      return 2;
    }
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    // Only a genuine crash reaches here: the collector converts unreadable or
    // unparseable input into a FAILED envelope instead of throwing.
    process.stderr.write(`checktest: analysis of '${options.test}' failed: ${(error as Error).message}\n`);
    return 1;
  }
}

/**
 * S3 hardening: upper bound on a `--mutation-report` file (extracted to
 * src/application/services/evidence-providers.ts with the evidence providers).
 */
export { MAX_MUTATION_REPORT_BYTES } from './application/services/evidence-providers';

// `process.exitCode` rather than `process.exit()`: stdout is asynchronous when
// piped, and exiting immediately can truncate the report.
if (require.main === module) {
  // Interrupted execution (SIGINT): if the handler is reached it exits with
  // the crash bucket code (1) so the 0/1/2 contract holds — 130 would be a
  // fourth exit code (owner ruling 2026-11-30). No async work, no filesystem
  // mutation: signal-safe. Signal delivery is racy: a process killed before
  // this registration point (module load) terminates by OS default signal
  // death, like any SIGINT-killed process. CheckTest creates no long-lived
  // temp dirs of its own outside mutation-sandbox init (idempotent); an
  // orphaned .checktest-sandbox/ is safe and removable via rm -rf.
  process.on('SIGINT', () => {
    process.exit(1);
  });
  process.exitCode = main(process.argv.slice(2));
}
