#!/usr/bin/env node
/**
 * CLI entry point (plan task 6; KickOff:179, :224).
 *
 * This is the ONE composition module: it is the only place that imports the
 * collector, the engine and the reporter together (plan §1, seam map "E1
 * composition point"). It contains no evaluation logic — it parses flags,
 * wires the three layers in a fixed order, and maps outcomes to exit codes:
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

import { existsSync, mkdirSync, statSync } from 'fs';
import { readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { join, dirname } from 'path';

import { defaultRegistry, resolveAdapter } from './adapters/registry';
import { typescriptAdapter } from './adapters/typescript/adapter';
import { applyCoverageReport } from './providers/coverage';
import { applyJestReport } from './providers/jest';
import { applyMutationReport } from './providers/mutation';
import { AnalysisOutput, AnalysisStatus, Completeness, TestType } from './core/analysis';
import { EVIDENCE_ASSERTION_COUNT } from './adapters/typescript/support';
import { applyConfigToRule, CheckTestConfig, loadConfig, UsageError } from './core/config';
import { evaluateRule, evaluateTests } from './core/evaluation';
import { Availability, Provenance } from './core/evidence';
import { RuleStatus, type RuleMetadata } from './core/rule';
import { EvaluationStatus } from './core/result';
import { buildConfigContext, toJson, REPORT_SCHEMA_VERSION, type ReportExtras } from './reporters/json';
import { toSarifRuns } from './reporters/sarif';
import { toHtml, type BaselineViewInput } from './reporters/html';
import { toMarkdown } from './reporters/markdown';
import { CT_INT_001 } from './rules/ct-int-001';
import { CT_INT_003 } from './rules/ct-int-003';
import { CT_INT_004 } from './rules/ct-int-004';
import { CT_INT_005 } from './rules/ct-int-005';
import { CT_COV_001 } from './rules/ct-cov-001';
import { CT_MUT_001 } from './rules/ct-mut-001';
import { CT_FRESH_001 } from './rules/ct-fresh-001';
import { CT_INT_006 } from './rules/ct-int-006';
import { CT_DET_001 } from './rules/ct-det-001';
import { CT_EXC_001 } from './rules/ct-exc-001';
import { allRules, getRule, localDecisionRuleIds, registerRule, thresholdsInertRuleIds } from './rules/registry';
import { runMutationSandbox, MUTATION_SANDBOX_USAGE } from './sandbox/cli';
import { BaselineError, compareBaselines, readAndValidateBaseline, type Baseline } from './baseline';
import { BASELINE_USAGE, buildBaseline, runBaseline, type BaselineCheckRun } from './baseline/cli';
import { buildProvenanceManifest, writeProvenanceManifest, type DecidedBy } from './provenance';
import { readLogStatus, resolveLogRoot, writeRunLog, type RunLogLimits } from './runlog';
import { buildPolicyInput, evaluatePolicy, formatPolicyDisclosure, type PolicyEvaluation } from './policy';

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

/** A dispatch failure: no adapter matched the test file (ADR-034). Exit 2 —
 * the same "no verdict produced" bucket as an all-FAILED run — NOT exit 1,
 * which stays reserved for flag misuse and crashes. */
class UnsupportedDispatchError extends UsageError {}

const USAGE = [
  'Usage: checktest [check] --test <path> [--type <TYPE>] [--rule <id>] [--format <fmt>] [--config <path>]',
  '',
  '  --test <path>   test file to analyze (required)',
  '  --type <TYPE>   declared test type: ' + Object.values(TestType).join(' | '),
  '                  (default UNKNOWN; never inferred from the file)',
  '  --adapter <id>  adapter to dispatch with (default: resolved via flag > manifest > extension, ADR-034)',
  '  --framework <name>  declared framework for the analyzed file, beating detection (§10; default: detected; unknown values fail closed as UNSUPPORTED)',
  '  --rule <id>     rule to evaluate (repeatable; default ' +
    CT_INT_001.id +
    '); DRAFT rules are opt-in via --rule; DEPRECATED rules run by default',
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

export interface Options {
  test: string;
  type: TestType;
  rules: string[];
  format: string;
  coverageReport?: string;
  coverageMap?: string[];
  /** CT-COV-001: the coverage report came from a run scoped to one test file. */
  perTestRun?: boolean;
  /** Per-declaration coverage attribution (Tier 1/2/3); flag-gated, default off. */
  perDeclarationCoverage?: boolean;
  /** Declared source revision (--source-revision); beats config sourceRevision. */
  sourceRevision?: string;
  mutationReport?: string;
  /** Declared mutation report revision (--mutation-source-revision). */
  mutationSourceRevision?: string;
  /** External Jest --json report (--jest-report); advisory per-declaration flaky signal (ADR-049). */
  jestReport?: string;
  /** Declared Jest report revision (--jest-source-revision). */
  jestSourceRevision?: string;
  /** Path to write provenance manifest sidecar (--provenance). */
  provenancePath?: string;
  /**
   * `--no-log` suppresses BOTH run-log write paths (the verdict report and the
   * no-adapter envelope) AND the `.gitignore` append. It does NOT suppress
   * `--provenance`, which stays independent.
   */
  noLog?: boolean;
  /** `--log-max`: cap one run log's size in bytes (§46); omitted = no cap. */
  logMax?: number;
  /** `--log-retention`: keep at most N run logs (§46); omitted = unlimited. */
  logRetention?: number;
  /** Explicit adapter id (--adapter); beats manifest/extension layers (ADR-034). */
  adapter?: string;
  /**
   * Declared framework (--framework); beats the config `frameworkOverride` key
   * and per-file detection (§10 declared override, P2-12).
   */
  framework?: string;
  config?: CheckTestConfig;
  /** Path passed to --config; kept so provenance can record the source. */
  configPath?: string;
  /** Raw --baseline path (check only; validated and loaded into `baseline`). */
  baselinePath?: string;
  /** Loaded, validated baseline for view-only comparison (--format html|markdown only). */
  baseline?: Baseline;
  /**
   * The rule was named EXPLICITLY on the command line (--rule). A DRAFT rule
   * is evaluated only when this is true (D6).
   */
  ruleExplicit?: boolean;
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

function expandAllRules(options: Options): void {
  for (const r of allRules()) {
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
function handleValueLessFlag(flag: string, options: Options): boolean {
  if (flag === '--per-test-run') {
    options.perTestRun = true;
    return true;
  }
  if (flag === '--per-declaration-coverage') {
    options.perDeclarationCoverage = true;
    return true;
  }
  if (flag === '--all-rules') {
    expandAllRules(options);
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
function finalizeOptions(options: Options): void {
  if (options.test === '') {
    throw new UsageError('--test <path> is required');
  }
  if (options.rules.length === 0) {
    options.rules = [CT_INT_001.id];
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

function parseArgs(argv: readonly string[]): Options {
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
    if (handleValueLessFlag(flag, options)) {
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
        if (getRule(value) === undefined) {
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
          [
            CT_INT_001.id,
            CT_INT_003.id,
            CT_INT_004.id,
            CT_INT_005.id,
            CT_COV_001.id,
            CT_MUT_001.id,
            CT_FRESH_001.id,
            CT_INT_006.id,
            CT_DET_001.id,
          ],
          localDecisionRuleIds(),
          thresholdsInertRuleIds(),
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

  finalizeOptions(options);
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

function runDoctorDispatch(testPath: string, json: boolean, adapter?: string): number {
  // ADR-034 precedence (flag > manifest > extension): thread the explicit id
  // through the SAME resolveAdapter call shape as check (runAnalysis). An
  // unregistered id falls through the structural layers
  // (src/adapters/registry.ts:90-93) — never a fake success.
  let resolution = resolveAdapter(testPath, { adapter }, { manifestExists: (name) => existsSync(name) });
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

function runDoctorEnv(configPath: string | undefined, json: boolean): number {
  let configStatus: 'not-supplied' | 'valid' = 'not-supplied';
  let loaded: CheckTestConfig | undefined;
  if (configPath !== undefined) {
    loaded = loadConfig(
      configPath,
      [
        CT_INT_001.id,
        CT_INT_003.id,
        CT_INT_004.id,
        CT_INT_005.id,
        CT_COV_001.id,
        CT_MUT_001.id,
        CT_FRESH_001.id,
        CT_INT_006.id,
        CT_DET_001.id,
      ],
      localDecisionRuleIds(),
      thresholdsInertRuleIds(),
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

  const adapters = defaultRegistry.list().map((adapter) => ({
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

function runDoctor(args: readonly string[]): number {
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
      return runDoctorDispatch(parsed.testPath, parsed.json, parsed.adapter);
    }
    return runDoctorEnv(parsed.configPath, parsed.json);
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

function runExplain(args: readonly string[]): number {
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
  const rule = getRule(parsed.rule);
  if (rule === undefined) {
    const registered = allRules()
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

function runPlan(args: readonly string[]): number {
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
  const options: Options = {
    test: parsed.testPath,
    type: parsed.type,
    rules: [],
    format: FORMAT_JSON,
    coverageMap: [],
  };
  let resolution: { adapterId: string | null; decidedBy: string; reason: string | null };
  let analysis: AnalysisOutput;
  try {
    const resolved = resolveAnalysisAdapter(parsed.testPath, parsed.adapter);
    resolution = resolved.resolution;
    analysis = collectAnalysisWithEvidence(options, resolved.resolution, resolved.adapter).analysis;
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
  const activeRules = allRules().filter((rule) => rule.status === RuleStatus.ACTIVE);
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
function runCheckForBaseline(checkArgv: readonly string[]): { report: string; rules: string[] } {
  const options = parseArgs(checkArgv);
  const baseRule = getRule(options.rules[0]);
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
    const result = runAnalysis(baselineOptions);
    return { report: result.report, rules: [...baselineOptions.rules] };
  } catch (error) {
    if (error instanceof UnsupportedDispatchError) {
      throw new BaselineError(error.message);
    }
    throw error;
  }
}

/**
 * Run one analysis and write its report.
 *
 * @returns the process exit code (0 = at least one scope reached a verdict,
 *   1 = usage error or crash, 2 = no scope reached a verdict)
 */
export function main(argv: readonly string[]): number {
  // Registration is explicit here, never an import side effect, so importing
  // this module has no observable behaviour.
  // Registration happens BEFORE --config is parsed (parseArgs runs after). The
  // config is applied per registered rule below, after parseArgs, gating
  // `enabled` rules by unregistering. Enabled flags are therefore the
  // config-controlled switch over registration (minimal, no new dispatchers).
  registerRule(CT_INT_001);
  registerRule(CT_INT_003);
  registerRule(CT_INT_004);
  registerRule(CT_INT_005);
  registerRule(CT_COV_001);
  registerRule(CT_MUT_001);
  registerRule(CT_FRESH_001);
  registerRule(CT_INT_006);
  registerRule(CT_DET_001);
  registerRule(CT_EXC_001);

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
      return runDoctor(args.slice(1));
    case 'explain': // Phase 2b — rule metadata
      return runExplain(args.slice(1));
    case 'plan': // Layer 2 — read-only rule-readiness probe
      return runPlan(args.slice(1));
    case 'mutation-sandbox': // U8 — external Stryker working area
      return runMutationSandbox(args.slice(1));
    case 'baseline': // Phase 3 (P3.2) — create/validate/compare/update (docs/baseline-contract.md §2)
      return runBaseline(args.slice(1), { version: VERSION, runCheck: runCheckForBaseline });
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
    options = parseArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${USAGE}\n`);
      return 1;
    }
    throw error;
  }

  const ruleId = options.rules[0];
  const baseRule = getRule(ruleId);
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
    const result = runAnalysis(options);
    process.stdout.write(`${result.report}\n`);
    // T6 (owner ruling O2, 2026-11-22): the warning is human-readable stderr
    // only — the report envelope and its FAILED classification are unchanged.
    if (result.warning !== undefined) process.stderr.write(`${result.warning}\n`);
    return result.exitCode;
  } catch (error) {
    if (error instanceof UnsupportedDispatchError) {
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
 * T6 (owner ruling O2, 2026-11-22) — a `.tsx` file that fails to parse keeps its
 * report-level FAILED entry unchanged (no report-schema version / envelope change) and
 * additionally yields a one-line human-readable warning for the CLI's stderr
 * channel. Scoped to `.tsx` so the long-standing "FAILED is reported in JSON,
 * never stderr" contract for `.ts` (case-11) is untouched. Returns undefined for
 * every non-TSX / non-parse outcome, so no other report path changes.
 */
function tsxParseWarning(filePath: string, analysis: AnalysisOutput): string | undefined {
  if (!filePath.endsWith('.tsx')) return undefined;
  if (analysis.analysis.status !== AnalysisStatus.FAILED) return undefined;
  const reason = analysis.evidence[EVIDENCE_ASSERTION_COUNT]?.reason;
  if (typeof reason !== 'string' || !reason.startsWith('parse diagnostics')) return undefined;
  return `checktest: TSX parse failure: ${filePath}: ${reason}`;
}

/** Per-rule evaluation unit extracted from runAnalysis (U7 follow-up, crap reduction). */
export interface RuleRun {
  rule: NonNullable<ReturnType<typeof getRule>>;
  evaluation: ReturnType<typeof evaluateRule>;
  scopes: ReturnType<typeof evaluateTests>;
}

export function runOneRule(
  rid: string,
  analysis: AnalysisOutput,
  explicitRuleIds: ReadonlySet<string>,
  config: Options['config'],
): RuleRun {
  const baseRule = getRule(rid)!;
  const overrideForSelected = config?.rules?.[baseRule.id];
  const r = overrideForSelected === undefined ? baseRule : applyConfigToRule(baseRule, overrideForSelected);
  const ev = evaluateRule(r, analysis, explicitRuleIds);
  const sc = evaluateTests(r, analysis, explicitRuleIds);
  return { rule: r, evaluation: ev, scopes: sc };
}

export function buildRuleReports(
  runs: RuleRun[],
  analysis: AnalysisOutput,
): { rule: string; ruleResults: unknown; summary: unknown; deprecatedSince?: string }[] {
  return runs.map((r) => {
    // File-level-only rules (CT-MUT-001/CT-FRESH-001) carry their verdict on the
    // subject evaluation and produce no per-test scopes. Serialize that subject
    // scope so the per-rule sub-report total matches its top-level contribution.
    const scopes =
      r.scopes.length > 0
        ? r.scopes
        : r.rule.file_level_only === true
          ? [{ test: null, status: r.evaluation.status, finding: r.evaluation.finding }]
          : r.scopes;
    // Avoid evaluationScopes() CT-MUT-001 special-case double-injection when we
    // already supplied the synthesized subject scope above.
    const evaluation =
      r.rule.file_level_only === true && r.scopes.length === 0
        ? { status: r.evaluation.status, finding: null }
        : r.evaluation;
    const single = JSON.parse(toJson(analysis, evaluation, scopes, undefined, [r.rule.id])) as {
      ruleResults: unknown;
      summary: unknown;
    };
    // D7 present-only: each sub-report pins its own rule's deprecation version,
    // omitted when the rule declares none (never an empty string).
    return {
      rule: r.rule.id,
      ruleResults: single.ruleResults,
      summary: single.summary,
      ...(r.rule.deprecatedSince !== undefined ? { deprecatedSince: r.rule.deprecatedSince } : {}),
    };
  });
}

/**
 * Pure collect→evaluate→serialize pipeline. No I/O, no process references; the
 * optional `warning` string is data for `main()` to write to stderr.
 */

function writeProvenanceIfRequested(
  options: Options,
  resolution: { adapterId: string; decidedBy: string },
  exitCode: number,
  runIdentityRevision: string | null,
  manifestFramework?: string,
): void {
  if (options.provenancePath === undefined) return;
  const manifest = buildProvenanceManifest({
    testPath: options.test,
    rules: options.rules,
    adapter: resolution.adapterId,
    decidedBy: resolution.decidedBy as DecidedBy,
    exitCode,
    reportFilePath: null,
    command: process.argv.slice(2).join(' '),
    ...(options.coverageReport !== undefined ? { coverageReportPath: options.coverageReport } : {}),
    ...(options.mutationReport !== undefined ? { mutationReportPath: options.mutationReport } : {}),
    ...(options.sourceRevision !== undefined ? { coverageSourceRevision: options.sourceRevision } : {}),
    runIdentityRevision,
    ...(options.mutationSourceRevision !== undefined ? { mutationSourceRevision: options.mutationSourceRevision } : {}),
    // ADR-049 (T5, plan F2): the Jest input is recorded present-only, mirroring
    // coverageReportPath/mutationReportPath above.
    ...(options.jestReport !== undefined ? { jestReportPath: options.jestReport } : {}),
    ...(options.jestSourceRevision !== undefined ? { jestSourceRevision: options.jestSourceRevision } : {}),
    ...(manifestFramework !== undefined ? { manifestFramework } : {}),
    config: {
      type: options.type,
      format: options.format,
      ruleExplicit: options.ruleExplicit,
      adapter: options.adapter,
      coverageMap: options.coverageMap,
      perTestRun: options.perTestRun,
      perDeclarationCoverage: options.perDeclarationCoverage,
      sourceRevision: options.sourceRevision,
      configSourceRevision: options.config?.sourceRevision,
      configPath: options.configPath,
    },
  });
  mkdirSync(dirname(options.provenancePath), { recursive: true });
  writeProvenanceManifest(options.provenancePath, manifest);
}

function resolveManifestFramework(
  testPath: string,
  detectedFramework: string | undefined,
  decidedBy: string,
): string | undefined {
  if (decidedBy !== 'manifest') return undefined;
  const testDir = dirname(testPath);
  const candidates = [
    join(testDir, 'package.json'),
    join(testDir, '..', 'package.json'),
    join(testDir, '..', '..', 'package.json'),
  ];
  // Nearest manifest wins: candidates are ordered testDir -> parent -> grandparent,
  // so the first package.json that declares any supported framework is authoritative.
  const SUPPORTED = ['jest', 'vitest', 'mocha'] as const;
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const present = SUPPORTED.filter((name) => {
        return (pkg.devDependencies && name in pkg.devDependencies) || (pkg.dependencies && name in pkg.dependencies);
      });
      if (present.length > 0) {
        if (detectedFramework && (present as readonly string[]).includes(detectedFramework)) {
          return detectedFramework;
        }
        return present[0];
      }
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

/**
 * S3 hardening: upper bound on a `--mutation-report` file, checked BEFORE the
 * file is read/parsed so an unbounded report cannot exhaust parse memory.
 * 10 MiB is ~36x the largest JSON artifact in this repo and ~20000x the largest
 * real Stryker fixture we ship; real-world Stryker reports are single-digit MB.
 */
export const MAX_MUTATION_REPORT_BYTES = 10 * 1024 * 1024;

/**
 * Refuse an EXISTING mutation report above MAX_MUTATION_REPORT_BYTES (S3) before
 * `applyMutationReport` reads it. A missing/unreadable file is left to the
 * provider's documented UNKNOWN-record path (exit 0); only an oversize existing
 * file is a usage error, mirroring the `unsupported --format` precedent
 * (docs/exit-codes.md row 1, "invalid value").
 */
function assertMutationReportSize(path: string): void {
  let size: number;
  try {
    size = statSync(path).size;
  } catch {
    // Missing/unreadable: applyMutationReport emits its UNKNOWN record with the
    // read reason (mutation.ts:346). Not this guard's concern.
    return;
  }
  if (size > MAX_MUTATION_REPORT_BYTES) {
    throw new UsageError(
      `--mutation-report '${path}' is ${size} bytes; the limit is ${MAX_MUTATION_REPORT_BYTES} bytes (S3 guard against unbounded report parsing)`,
    );
  }
}

/**
 * Apply report-backed evidence to the analysis envelope. Composition of the
 * collector output with the coverage/mutation providers belongs to the CLI
 * dispatcher; this helper only moves that existing block off runAnalysis's
 * complexity count. Return value is the rewritten envelope.
 */
/**
 * Git HEAD for report freshness (WP1.3), falling back to 'unknown' outside a
 * repo. Extracted so the adapter collect call (collectAnalysisWithEvidence) and
 * the report-backed providers (applyEvidenceProviders) resolve the analyzed
 * revision identically.
 */
function detectAnalyzedRevision(): string {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function applyEvidenceProviders(options: Options, analysis: AnalysisOutput, adapterId: string): AnalysisOutput {
  // Git HEAD auto-detect for report freshness (WP1.3): when a report is
  // supplied, obtain the analyzed revision from git HEAD (falling back to
  // 'unknown' outside a repo) and pass it to the providers as analyzed_revision.
  let analyzedRevision: string | undefined;
  if (
    options.coverageReport !== undefined ||
    options.mutationReport !== undefined ||
    options.jestReport !== undefined
  ) {
    analyzedRevision = detectAnalyzedRevision();
  }
  if (options.coverageReport !== undefined || (options.coverageMap !== undefined && options.coverageMap.length > 0)) {
    // Coverage report path is required for a mapping to resolve; if only a map is
    // supplied without a report, there is nothing to map and we skip.
    if (options.coverageReport !== undefined) {
      // D-20261112-6: the core coverage provider (Istanbul/c8 lcov) applies ONLY
      // when the resolved adapter is the TypeScript adapter. Non-TS adapters own
      // their coverage evidence end-to-end (they consumed --coverage-report inside
      // collectAnalysis per D-20261112-5); applying the provider here would clobber
      // the adapter-supplied KNOWN record back to UNKNOWN.
      if (adapterId === typescriptAdapter.id) {
        // Declared source revision precedence (design decision): CLI flag beats
        // config key; absent both, nothing is declared and the provider keeps
        // the revision-less INDETERMINATE path (keep_guard).
        const declaredRevision = options.sourceRevision ?? options.config?.sourceRevision;
        analysis = applyCoverageReport(analysis, options.coverageReport, {
          analyzedRevision,
          ...(declaredRevision !== undefined ? { source_revision: declaredRevision } : {}),
          coverageMap: options.coverageMap,
          per_test_run: options.perTestRun,
          per_declaration_coverage: options.perDeclarationCoverage,
        });
      }
    }
  }
  // Mutation evidence is file-level only. When --mutation-report points to a
  // parseable Stryker report, CT-MUT-001 (registered cli.ts:187) consumes the
  // mutation_score record and can flip the verdict (PASS ≥ 0.5, FAIL < 0.5);
  // missing / malformed / zero-valid / mismatched evidence stays INDETERMINATE.
  if (options.mutationReport !== undefined) {
    // S3: size cap enforced pre-parse (see assertMutationReportSize).
    assertMutationReportSize(options.mutationReport);
    analysis = applyMutationReport(analysis, options.mutationReport, {
      analyzedRevision,
      coverageMap: options.coverageMap,
      ...(options.mutationSourceRevision !== undefined
        ? { mutationSourceRevision: options.mutationSourceRevision }
        : {}),
    });
  }
  // Jest ingestion (ADR-049): advisory per-declaration flaky signal, present-only
  // and verdict-blind. Parse-only: a missing/malformed/unknown-shape report
  // degrades to UNKNOWN/INDETERMINATE, never a crash and never an exit-code move.
  if (options.jestReport !== undefined) {
    analysis = applyJestReport(analysis, options.jestReport, {
      analyzedRevision,
      ...(options.jestSourceRevision !== undefined ? { sourceRevision: options.jestSourceRevision } : {}),
    });
  }
  return analysis;
}

/** Validate every named rule up front (extracted from runAnalysis, backlog #5). */
function validateNamedRules(rules: readonly string[]): void {
  for (const rid of rules) {
    if (getRule(rid) === undefined) {
      throw new UsageError(`unknown --rule '${rid}'`);
    }
  }
}

/**
 * Resolve the adapter for a test path and fail loudly when dispatch is
 * unsupported (extracted from runAnalysis, backlog #5). ADR-034 precedence
 * (flag > manifest > extension) with real-filesystem manifest checks.
 */
function resolveAnalysisAdapter(testPath: string, adapterFlag: string | undefined) {
  const resolution = resolveAdapter(testPath, { adapter: adapterFlag }, { manifestExists: (name) => existsSync(name) });
  // The registry pairs a null adapterId with decidedBy 'unsupported', so both
  // conditions name the same outcome — the guard rejects the unsupported pair.
  if (resolution.adapterId === null || resolution.decidedBy === 'unsupported') {
    throw new UnsupportedDispatchError(`UNSUPPORTED: no adapter matched for ${testPath}`);
  }
  // Non-null by the guard above (registry returns null only on unsupported).
  const adapter = defaultRegistry.get(resolution.adapterId);
  if (adapter === undefined) {
    throw new Error(`checktest: adapter '${resolution.adapterId}' disappeared from the registry`);
  }
  return { resolution, adapter };
}

/**
 * Collect the analysis, stamp dispatch provenance (ADR-035) and apply the
 * report-backed evidence providers (extracted from runAnalysis, backlog #5).
 * `warning` is the TSX parse warning, computed before the providers rewrite the
 * envelope so it reads the collector's own parse-diagnostics reason verbatim.
 */
function collectAnalysisWithEvidence(
  options: Options,
  resolution: ReturnType<typeof resolveAdapter>,
  adapter: NonNullable<ReturnType<typeof defaultRegistry.get>>,
): { analysis: AnalysisOutput; warning?: string } {
  // Adapter-owned coverage (python) establishes report freshness against the
  // analyzed revision. Thread it so a stale/unknown report degrades to UNKNOWN
  // instead of defaulting to a no-freshness-claim KNOWN (task-8 measured gap:
  // CLI never threaded analyzedRevision, so a stale python proof was treated as
  // fresh). Thread ONLY an explicitly supplied revision (--source-revision or
  // the config key); never git-detect a default: a revision-less report keeps
  // the adapter's legacy no-freshness-claim KNOWN path (D-20261112-6,
  // collector.ts pythonCoverageFreshness undefined→KNOWN). Git-HEAD detection
  // remains only on the TS provider path (applyEvidenceProviders). Absent a
  // coverage report the option stays unset (inert).
  const analyzedRevision =
    options.coverageReport !== undefined ? (options.sourceRevision ?? options.config?.sourceRevision) : undefined;
  // §10 declared framework override (P2-12): the explicit --framework flag
  // beats the config key (mirrors --source-revision vs sourceRevision above);
  // unset on both sides threads nothing and behavior stays byte-identical.
  const frameworkOverride = options.framework ?? options.config?.frameworkOverride;
  let analysis = adapter.collectAnalysis(options.test, {
    declaredType: options.type,
    ...(frameworkOverride !== undefined ? { frameworkOverride } : {}),
    ...(options.coverageReport !== undefined ? { coverageReport: options.coverageReport } : {}),
    ...(options.coverageMap !== undefined ? { coverageMap: options.coverageMap } : {}),
    ...(options.perTestRun !== undefined ? { perTestRun: options.perTestRun } : {}),
    ...(analyzedRevision !== undefined ? { analyzedRevision } : {}),
  });
  // Computed before the providers below rewrite the envelope, so the warning
  // reads the collector's own parse-diagnostics reason verbatim.
  const warning = tsxParseWarning(options.test, analysis);
  // ADR-035: the dispatch decision rides on the envelope, so a consumer can
  // reconstruct WHY this adapter ran, not just WHICH one. Both fields are
  // additive and optional; the providers below spread the envelope, so they
  // survive the coverage/mutation rewrites.
  analysis.adapter = resolution.adapterId as string;
  analysis.decidedBy = resolution.decidedBy as 'flag' | 'manifest' | 'extension';
  // Manifest-declared framework provenance: when dispatch decidedBy=manifest,
  // surface framework declared in nearest package.json.
  const mf = resolveManifestFramework(options.test, analysis.subject.framework, resolution.decidedBy);
  if (mf !== undefined) analysis.subject.manifestFramework = mf;
  analysis = applyEvidenceProviders(options, analysis, resolution.adapterId as string);
  return { analysis, ...(warning !== undefined ? { warning } : {}) };
}

/**
 * Serialize the report for the selected format (extracted from runAnalysis,
 * backlog #5). Format is a pure serialization choice on the SAME evaluation:
 * SARIF is additive and takes precedence; JSON remains the default and stays
 * byte-unchanged.
 */
/**
 * Optional report-envelope provenance context (provenance contract §2.1/§2.7):
 * caller-supplied repository revision plus a deterministic fingerprint over the
 * effective configuration. No env, secrets, raw argv, or absolute paths.
 */
function reportExtras(options: Options, analysis: AnalysisOutput, rules: readonly string[]): ReportExtras {
  const sourceRevision = options.sourceRevision ?? options.config?.sourceRevision;
  const framework = options.framework ?? options.config?.frameworkOverride;
  const overrides = options.config?.rules;
  const config = buildConfigContext({
    rules,
    type: analysis.analysis.test_type.value,
    ...(analysis.adapter !== undefined ? { adapter: analysis.adapter } : {}),
    ...(framework !== undefined ? { framework } : {}),
    ...(overrides !== undefined && Object.keys(overrides).length > 0 ? { overrides } : {}),
    flags: {
      per_test_run: options.perTestRun === true,
      per_declaration_coverage: options.perDeclarationCoverage === true,
    },
    ...(options.coverageMap !== undefined && options.coverageMap.length > 0
      ? { coverageMap: options.coverageMap }
      : {}),
    ...(sourceRevision !== undefined ? { sourceRevision } : {}),
    ...(options.mutationSourceRevision !== undefined ? { mutationSourceRevision: options.mutationSourceRevision } : {}),
    ...(options.jestSourceRevision !== undefined ? { jestSourceRevision: options.jestSourceRevision } : {}),
  });
  return {
    ...(sourceRevision !== undefined ? { repository: { revision: sourceRevision } } : {}),
    config,
  };
}

function serializeReport(
  options: Options,
  analysis: AnalysisOutput,
  runs: RuleRun[],
  first: RuleRun,
  policy?: PolicyEvaluation,
): string {
  if (options.format === FORMAT_SARIF) {
    // One SARIF run per named rule, in named order (additive): a single-rule
    // run stays the exact one-run log the goldens pin byte-for-byte.
    return toSarifRuns(
      analysis,
      runs.map((r) => ({ rule: r.rule, evaluation: r.evaluation, evaluations: r.scopes })),
    );
  }
  const jsonReport = serializeJsonEnvelope(options, analysis, runs, first);
  if (options.format === FORMAT_HTML || options.format === FORMAT_MARKDOWN) {
    // P6.2: presentation-only reports over the same JSON envelope + recorded
    // policy. P6.4 (D-20261218-6): an explicit --baseline embeds the in-process
    // P3.3/P3.4 comparison into the view only — no envelope field, no exit-code
    // change; absent --baseline keeps the "no baseline supplied" state.
    const baseline = buildBaselineViewInput(options, jsonReport, runs);
    const view = {
      report: jsonReport,
      rules: runs.map((r) => r.rule),
      ...(policy !== undefined ? { policy } : {}),
      ...(baseline !== undefined ? { baseline } : {}),
    };
    return options.format === FORMAT_HTML ? toHtml(view) : toMarkdown(view);
  }
  return jsonReport;
}

/**
 * Build the view-only baseline comparison for `check --baseline` from the
 * loaded baseline and the current JSON report, reusing the same projection
 * (`buildBaseline`) and comparison engine (`compareBaselines`) as
 * `baseline compare` — no second comparison engine.
 */
function buildBaselineViewInput(options: Options, jsonReport: string, runs: RuleRun[]): BaselineViewInput | undefined {
  if (options.baseline === undefined) return undefined;
  const currentRun: BaselineCheckRun = { report: jsonReport, rules: runs.map((r) => r.rule.id) };
  const current = buildBaseline(currentRun, undefined, VERSION);
  const result = compareBaselines(options.baseline, current);
  return {
    ...(options.baseline.repository.revision !== undefined
      ? { baselineRevision: options.baseline.repository.revision }
      : {}),
    ...(current.repository.revision !== undefined ? { currentRevision: current.repository.revision } : {}),
    result,
  };
}

/** The JSON report envelope (default format; also the source for html/markdown views). */
function serializeJsonEnvelope(options: Options, analysis: AnalysisOutput, runs: RuleRun[], first: RuleRun): string {
  if (runs.length > 1) {
    const ruleReports = buildRuleReports(runs, analysis);
    // Aggregate top-level ruleResults/summary across ALL rules (not just the
    // first). Per-test scopes come from each rule's evaluateTests(); file-level-
    // only rules (e.g. CT-MUT-001/CT-FRESH-001) carry their verdict on the
    // subject evaluation with no per-test scopes.
    const allScopes = runs.flatMap((r) => {
      if (r.scopes.length > 0) return r.scopes;
      if (r.rule.file_level_only === true) {
        return [{ test: null, status: r.evaluation.status, finding: r.evaluation.finding }];
      }
      return r.scopes;
    });
    const anyEvaluated =
      allScopes.some((scope) => scope.status === EvaluationStatus.EVALUATED) ||
      runs.some((r) => r.evaluation.status === EvaluationStatus.EVALUATED);
    // No single evaluated rule exists in a multi-rule run, so the top-level
    // `deprecatedSince` ("the evaluated rule" per the schema) is deliberately
    // omitted — a per-rule deprecation cannot be stated for the whole report.
    // Per-rule identity lives in `rules[]` (each sub-report pins its own rule);
    // per-rule deprecation lives on `rules[].deprecatedSince` (multi-rule runs).
    const mergedEvaluation = {
      status: anyEvaluated ? EvaluationStatus.EVALUATED : EvaluationStatus.FAILED,
      finding: null,
    };
    return toJson(
      analysis,
      mergedEvaluation,
      allScopes,
      ruleReports as never,
      undefined,
      reportExtras(
        options,
        analysis,
        runs.map((r) => r.rule.id),
      ),
    );
  }
  return toJson(
    analysis,
    first.evaluation,
    first.scopes,
    undefined,
    [first.rule.id],
    reportExtras(
      options,
      analysis,
      runs.map((r) => r.rule.id),
    ),
  );
}

/**
 * Map the SET of scope evaluations to the exit code (extracted from runAnalysis,
 * backlog #5). Maps on the set of scope evaluations, NEVER on `analysis.status`:
 * under the FAILED-first order (evaluation.ts step 0) an aborted scope yields NO
 * verdict at all — no applicability N/A, no INDETERMINATE — so exit 2 means every
 * scope aborted, and exit 0 means at least one was decided. A per-test FAIL is a
 * decided verdict: it is reported in `testResults`/`summary` and does not change
 * the exit code (plan task 7).
 *
 * NO-TESTS LANDS IN THIS SAME BUCKET (user_decisions UD-8, which resolved DPC-2
 * on 2026-10-16). A file whose collector supplied `tests: []` yields
 * `evaluateTests` -> [] and therefore ZERO scopes: no scope was evaluated, so it
 * exits 2 exactly as an aborted evaluation does.
 *
 * Exit 2 is the SINGLE "no verdict" bucket. No new exit code is introduced: there
 * is no fourth value and no dedicated "no tests found" code, and
 * REPORT_SCHEMA_VERSION is not bumped. Exit 0 means at least one scope reached
 * EVALUATED, including a decided-but-not-failing N/A or INDETERMINATE. Exit 1
 * stays reserved for usage errors and genuine crashes.
 *
 * A no-tests file is NOT an analysis failure — `analysisStatus` stays SUCCESS
 * because the analysis itself completed — and it is NOT a rule FAIL: no scope
 * exists to hold a finding, so `ruleResults` and `testResults` stay empty rather
 * than carrying a fabricated verdict. Contract mirror: the tests plus this
 * comment (UD-8). C4: a file-level-only rule (CT-MUT-001) carries its decided
 * verdict on the subject evaluation even when evaluateTests returns no per-test
 * scopes, so the exit code follows the subject verdict in that case.
 */
function computeExitCode(runs: RuleRun[]): number {
  const anyDecided = runs.some((r) => {
    const isFileLevelOnly = r.rule.file_level_only === true;
    return isFileLevelOnly
      ? r.evaluation.status === EvaluationStatus.EVALUATED
      : r.scopes.some((scope) => scope.status === EvaluationStatus.EVALUATED);
  });
  return anyDecided ? 0 : 2;
}

/**
 * T3 verdict-path log hook: write the run log for a verdict report. The logged
 * artifact is the FULL JSON report even when stdout is SARIF, so the index
 * fields are read back off that JSON (summary, statuses, adapter) — the log
 * agrees with the report it describes. `writeRunLog` never throws.
 */
function writeVerdictRunLog(
  options: Options,
  analysis: AnalysisOutput,
  runs: RuleRun[],
  first: RuleRun,
  exitCode: number,
): string | undefined {
  const logReport = serializeReport({ ...options, format: FORMAT_JSON }, analysis, runs, first);
  const parsed = JSON.parse(logReport) as {
    analysisStatus: string;
    evaluationStatus: string;
    completeness: string;
    adapter?: string;
    summary: {
      total: number;
      pass: number;
      fail: number;
      indeterminate: number;
      not_applicable: number;
      failed: number;
    };
    run_identity?: { id: string; revPinned: boolean };
    repository?: { revision?: string };
    config?: { fingerprint?: string };
  };
  return writeRunLog(
    resolveLogRoot(),
    logReport,
    {
      test: options.test,
      rules: options.rules,
      exitCode,
      analysisStatus: parsed.analysisStatus,
      evaluationStatus: parsed.evaluationStatus,
      completeness: parsed.completeness,
      adapter: parsed.adapter ?? null,
      summary: parsed.summary,
      ...(parsed.run_identity !== undefined ? { runIdentity: parsed.run_identity } : {}),
      ...(parsed.repository?.revision !== undefined ? { sourceRevision: parsed.repository.revision } : {}),
      ...(parsed.config?.fingerprint !== undefined ? { configFingerprint: parsed.config.fingerprint } : {}),
    },
    logLimits(options),
  );
}

/** `--log-max` / `--log-retention` as a runlog limits object; both omitted = unlimited. */
function logLimits(options: Options): RunLogLimits {
  return { maxBytes: options.logMax, retention: options.logRetention };
}

export function runAnalysis(options: Options): {
  report: string;
  exitCode: number;
  warning?: string;
  policy?: PolicyEvaluation;
} {
  validateNamedRules(options.rules);
  const { resolution, adapter } = resolveAnalysisAdapter(options.test, options.adapter);
  const { analysis, warning } = collectAnalysisWithEvidence(options, resolution, adapter);
  // D6 (plan task 5.3): the rule ids the user named EXPLICITLY. A DRAFT rule
  // is evaluated only when its id is in this set; the default run names none,
  // so a draft rule stays excluded unless --rule opts in.
  const explicitRuleIds: ReadonlySet<string> =
    options.ruleExplicit === true ? new Set(options.rules) : new Set<string>();
  // Per-rule evaluation loop (U7). Only named rules are evaluated; never allRules().
  const runs: RuleRun[] = [];
  for (const rid of options.rules) {
    runs.push(runOneRule(rid, analysis, explicitRuleIds, options.config));
  }
  const first = runs[0];
  // Policy boundary (docs/policy-contract.md; ADR-054): one call at the
  // result/exit boundary. The policy layer only READS analysis/runs and
  // returns a disposition + exit code; the serialized report is untouched
  // (JSON/SARIF bytes unchanged). Absent `policy` config = no policy layer.
  // Evaluated before serialization so the html/markdown views can surface the
  // recorded disposition in their separate policy section (P6.2 §6).
  const policyConfig = options.config?.policy;
  const policyEvaluation =
    policyConfig === undefined ? undefined : evaluatePolicy(policyConfig, buildPolicyInput(analysis, runs));
  const report = serializeReport(options, analysis, runs, first, policyEvaluation);
  // Exit code maps on the SET of scope evaluations; the full rationale (UD-8
  // no-tests bucket, FAILED-first order) lives on computeExitCode. Behavior is
  // byte-identical to the former inline block.
  const baseExitCode = computeExitCode(runs);
  const exitCode = policyEvaluation === undefined ? baseExitCode : policyEvaluation.exitCode;
  writeProvenanceIfRequested(
    options,
    resolution as { adapterId: string; decidedBy: string },
    exitCode,
    // Same value toJson reads for the wire identity, after all providers ran.
    analysis.evidence.coverage?.source_revision ?? null,
    analysis.subject.manifestFramework,
  );
  // T3: log the full JSON report (even under --format sarif) beside the
  // provenance side-effect. `--no-log` skips it; a write failure only adds a
  // warning — the report, exit code and stdout are untouched (plan Design 6).
  let logWarning: string | undefined;
  if (options.noLog !== true) {
    try {
      logWarning = writeVerdictRunLog(options, analysis, runs, first, exitCode);
    } catch (error) {
      logWarning = `checktest: warning: could not write run log: ${(error as Error).message}`;
    }
  }
  // Policy disclosure is visible on stderr whenever a condition matched (even
  // disposition CLEAR: an ignored condition / applied exception is disclosed,
  // and incomplete analysis is never silently hidden). Clean policy runs stay
  // silent; no-policy runs are unchanged.
  const policyWarning =
    policyEvaluation !== undefined && policyEvaluation.conditions.length > 0
      ? formatPolicyDisclosure(policyEvaluation)
      : undefined;
  const warnings = [warning, logWarning, policyWarning].filter((w): w is string => w !== undefined);
  return {
    report,
    exitCode,
    ...(warnings.length > 0 ? { warning: warnings.join('\n') } : {}),
    ...(policyEvaluation !== undefined ? { policy: policyEvaluation } : {}),
  };
}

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
