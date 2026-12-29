/**
 * CLI adapter for the `baseline` subcommand family (docs/baseline-contract.md
 * §2; ADR-053). Argument parsing, dispatch to the owning modules, and output
 * only — the baseline logic lives in ./types.ts, ./project.ts, ./validate.ts,
 * ./storage.ts.
 *
 * Commands (owner-decided names, plan §6):
 *   baseline create   --test <check flags> [--baseline <path>] [--repository-id <id>] [--json]
 *   baseline validate [--baseline <path>] [--json]
 *   baseline compare  --test <check flags> [--baseline <path>] [--json]
 *   baseline update   --test <check flags> [--baseline <path>] [--repository-id <id>] [--json]
 *
 * Exit codes (P3.2-owned detail; contract §2.2):
 *   0 = success (create/update wrote, validate passed, compare produced an
 *       explicit classification — including NOT_COMPARABLE, which is a
 *       comparison classification, not an operational error)
 *   1 = usage error (unknown flag/subcommand, missing value, bad --test/--rule)
 *   2 = operational failure (missing/unreadable/invalid/unsupported baseline,
 *       no adapter matched, write failure)
 */

import type { AdapterRegistry } from '../adapters/registry';
import { UsageError } from '../core/config';
import { REPORT_SCHEMA_VERSION } from '../reporters/json';
import type { RuleRegistry } from '../rules/registry';
import { compareBaselines } from './compare';
import { baselineFromReport, serializeBaseline } from './project';
import { renderComparisonReport, serializeComparisonReportJson } from './report';
import { baselineExists, readAndValidateBaseline, readBaselineText, writeBaselineAtomic } from './storage';
import {
  BASELINE_FORMAT_VERSION,
  BaselineError,
  DEFAULT_BASELINE_PATH,
  type Baseline,
  type BaselineRule,
} from './types';
import { validateBaselineText } from './validate';

export const BASELINE_USAGE = [
  'Usage: checktest baseline create --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]',
  '       checktest baseline update --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]',
  '       checktest baseline validate [--baseline <path>] [--json]',
  '       checktest baseline compare --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]',
  '',
  '  --baseline <path>     baseline file (default ' + DEFAULT_BASELINE_PATH + '; no implicit discovery)',
  '  --repository-id <id>  caller-supplied repository id (recorded by create/update; current-side id for compare)',
  '  --json                emit machine-readable JSON (kind: baseline)',
  '',
  'create writes a new baseline and refuses to overwrite an existing target.',
  'update replaces an existing valid baseline atomically (temp file -> validate ->',
  'rename); the prior baseline stays byte-identical on any failure. validate and',
  'compare are strictly read-only. No baseline command writes run logs or edits',
  '.gitignore, and check never updates a baseline. .checktest/ is auto-gitignored',
  'by run logging, so committing a baseline at the default path needs an explicit',
  'negation (e.g. !.checktest/baseline.json) or --baseline <path>.',
  'compare validates the baseline and the current run, evaluates the comparability',
  'inputs, and reports the 9 comparison categories (COMPARABLE, PARTIAL, or',
  'NOT_COMPARABLE; no delta is forced across incompatible runs).',
  'Exits 0 on success (including NOT_COMPARABLE), 1 on usage error, 2 on a',
  'missing/invalid baseline or',
  'operational failure.',
].join('\n');

export type BaselineOperation = 'create' | 'validate' | 'compare' | 'update';

const OPERATIONS: readonly BaselineOperation[] = ['create', 'validate', 'compare', 'update'];

/** Check flags that consume the following token as their value. */
const CHECK_VALUE_FLAGS = new Set([
  '--test',
  '--type',
  '--rule',
  '--config',
  '--format',
  '--coverage-report',
  '--coverage-map',
  '--source-revision',
  '--mutation-report',
  '--mutation-source-revision',
  '--jest-report',
  '--jest-source-revision',
  '--adapter',
  '--framework',
  '--provenance',
  '--log-max',
  '--log-retention',
]);

/** Check flags baseline commands reject rather than silently ignore. */
const REJECTED_CHECK_FLAGS = new Set(['--format', '--provenance']);

export interface BaselineCliArgs {
  operation: BaselineOperation;
  baselinePath: string;
  json: boolean;
  repositoryId?: string;
  /** Pass-through argv for the check analysis parser (create/update/compare). */
  checkArgv: string[];
  help: boolean;
  version: boolean;
}

/** Result of the injected check analysis run (deps.runCheck). */
export interface BaselineCheckRun {
  report: string;
  /** Selected rule ids in run order (post --all-rules expansion). */
  rules: readonly string[];
}

export interface BaselineCliDeps {
  /** CheckTest CLI version (package.json version). */
  version: string;
  /** Composed adapter registry (adapter version lookup for baseline projection). */
  adapters: AdapterRegistry;
  /** Composed rule registry (rule version/status lookup for baseline projection). */
  rules: RuleRegistry;
  /**
   * Parse the check-style flags and run the analysis, returning the JSON
   * report. Must NOT write run logs or a provenance sidecar. Throws UsageError
   * for usage problems and BaselineError for operational dispatch failures.
   */
  runCheck(checkArgv: readonly string[]): BaselineCheckRun;
}

function parseBaselineArgs(args: readonly string[]): BaselineCliArgs {
  if (args.length === 0) {
    throw new UsageError('missing baseline subcommand; expected one of: ' + OPERATIONS.join(', '));
  }
  const operation = args[0] as BaselineOperation;
  if (!OPERATIONS.includes(operation)) {
    throw new UsageError(`unknown baseline subcommand '${args[0]}'; expected one of: ${OPERATIONS.join(', ')}`);
  }

  let baselinePath = DEFAULT_BASELINE_PATH;
  let json = false;
  let repositoryId: string | undefined;
  let help = false;
  let version = false;
  const checkArgv: string[] = [];

  const rest = args.slice(1);
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--help' || token === '-h') {
      help = true;
      continue;
    }
    if (token === '--version') {
      version = true;
      continue;
    }
    if (token === '--json') {
      json = true;
      continue;
    }
    if (token === '--baseline' || token === '--repository-id') {
      const value = rest[i + 1];
      if (value === undefined) {
        throw new UsageError(`missing value for '${token}'`);
      }
      if (token === '--baseline') {
        baselinePath = value;
      } else {
        if (value === '') throw new UsageError("missing value for '--repository-id'");
        repositoryId = value;
      }
      i += 1;
      continue;
    }
    if (CHECK_VALUE_FLAGS.has(token)) {
      const value = rest[i + 1];
      if (value === undefined) {
        throw new UsageError(`missing value for '${token}'`);
      }
      checkArgv.push(token, value);
      i += 1;
      continue;
    }
    // Value-less check flags and unknown tokens: pass through so the check
    // parser reports unknown arguments with its own message.
    checkArgv.push(token);
  }

  for (const flag of checkArgv) {
    if (REJECTED_CHECK_FLAGS.has(flag)) {
      throw new UsageError(`'${flag}' is not supported by baseline commands`);
    }
  }

  if (operation === 'validate') {
    if (repositoryId !== undefined) {
      throw new UsageError("'--repository-id' is not supported for baseline validate");
    }
    if (checkArgv.length > 0) {
      throw new UsageError(`unexpected argument '${checkArgv[0]}' for baseline validate`);
    }
  }

  return { operation, baselinePath, json, repositoryId, checkArgv, help, version };
}

function parseReportJson(run: BaselineCheckRun): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.report);
  } catch (error) {
    throw new BaselineError(`generated check report is not valid JSON: ${(error as Error).message}`);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new BaselineError('generated check report is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/** Exported for reuse: `check --baseline` projects the current run with the same path. */
export function buildBaseline(
  run: BaselineCheckRun,
  repositoryId: string | undefined,
  deps: Pick<BaselineCliDeps, 'version' | 'adapters' | 'rules'>,
): Baseline {
  const report = parseReportJson(run);
  const selectedRules: BaselineRule[] = run.rules.map((id) => {
    const rule = deps.rules.getRule(id);
    if (rule === undefined) throw new BaselineError(`rule '${id}' is not registered`);
    if (typeof rule.version !== 'string' || rule.version === '') {
      throw new BaselineError(`rule '${id}' has no version`);
    }
    return { id: rule.id, version: rule.version, status: rule.status };
  });
  const adapterId = typeof report.adapter === 'string' ? report.adapter : undefined;
  const adapterVersion = adapterId === undefined ? undefined : deps.adapters.get(adapterId)?.version;
  return baselineFromReport(report, {
    checktestVersion: deps.version,
    selectedRules,
    ...(repositoryId !== undefined ? { repositoryId } : {}),
    ...(adapterVersion !== undefined ? { adapterVersion } : {}),
  });
}

function countLines(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

function writeCreateOutput(operation: 'create' | 'update', target: string, baseline: Baseline, json: boolean): void {
  const status = operation === 'create' ? 'created' : 'updated';
  const payload = {
    kind: 'baseline',
    schemaVersion: REPORT_SCHEMA_VERSION,
    operation,
    status,
    baselinePath: target,
    baselineFormatVersion: BASELINE_FORMAT_VERSION,
    checktestVersion: baseline.checktestVersion,
    reportSchemaVersion: baseline.schemaVersion,
    completeness: baseline.completeness,
    ruleCount: baseline.rules.length,
    findingCount: baseline.findings.length,
  };
  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }
  process.stdout.write(
    countLines([
      `checktest baseline ${operation}`,
      `Baseline: ${target}`,
      `Status: ${status}`,
      `Format: v${BASELINE_FORMAT_VERSION} (report schema ${baseline.schemaVersion})`,
      `Rules: ${baseline.rules.length}`,
      `Findings: ${baseline.findings.length}`,
      `Completeness: ${baseline.completeness}`,
    ]),
  );
}

function runValidate(parsed: BaselineCliArgs): number {
  // Strictly read-only: readBaselineText reads only; a missing file is an explicit error.
  const text = readBaselineText(parsed.baselinePath);
  const errors = validateBaselineText(text);
  if (errors.length > 0) {
    throw new BaselineError(`invalid baseline '${parsed.baselinePath}': ${errors.join('; ')}`);
  }
  const baseline = JSON.parse(text) as Baseline;
  const payload = {
    kind: 'baseline',
    schemaVersion: REPORT_SCHEMA_VERSION,
    operation: 'validate',
    status: 'valid',
    baselinePath: parsed.baselinePath,
    baselineFormatVersion: baseline.baselineFormatVersion,
    checktestVersion: baseline.checktestVersion,
    reportSchemaVersion: baseline.schemaVersion,
    findingCount: baseline.findings.length,
  };
  if (parsed.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return 0;
  }
  process.stdout.write(
    countLines([
      'checktest baseline validate',
      `Baseline: ${parsed.baselinePath}`,
      'Status: valid',
      `Format: v${baseline.baselineFormatVersion} (report schema ${baseline.schemaVersion})`,
      `Findings: ${baseline.findings.length}`,
    ]),
  );
  return 0;
}

function runCreateOrUpdate(parsed: BaselineCliArgs, deps: BaselineCliDeps): number {
  const operation = parsed.operation as 'create' | 'update';
  const target = parsed.baselinePath;

  if (operation === 'create') {
    // Refuse before doing any work: the existing baseline stays byte-identical.
    if (baselineExists(target)) {
      throw new BaselineError(`baseline already exists at '${target}'; use 'checktest baseline update' to replace it`);
    }
  } else {
    // update replaces an EXISTING valid baseline only; a missing, malformed,
    // or invalid target is rejected without modifying it (roadmap §3.8).
    readAndValidateBaseline(target);
  }

  const run = deps.runCheck(parsed.checkArgv);
  const baseline = buildBaseline(run, parsed.repositoryId, deps);
  const content = serializeBaseline(baseline);
  writeBaselineAtomic(target, content, operation === 'create' ? 'exclusive' : 'replace');
  writeCreateOutput(operation, target, baseline, parsed.json);
  return 0;
}

function runCompare(parsed: BaselineCliArgs, deps: BaselineCliDeps): number {
  // Gate order (contract §5): reject missing/malformed/invalid/unsupported
  // baseline BEFORE running or comparing the current analysis.
  const { baseline } = readAndValidateBaseline(parsed.baselinePath);
  const run = deps.runCheck(parsed.checkArgv);
  const current = buildBaseline(run, parsed.repositoryId, deps);
  const result = compareBaselines(baseline, current);
  const report = { baselinePath: parsed.baselinePath, baseline, current, result };
  process.stdout.write(parsed.json ? serializeComparisonReportJson(report) : renderComparisonReport(report));
  return 0;
}

function runBaselineInner(parsed: BaselineCliArgs, deps: BaselineCliDeps): number {
  if (parsed.help) {
    process.stdout.write(`${BASELINE_USAGE}\n`);
    return 0;
  }
  if (parsed.version) {
    process.stdout.write(`${deps.version}\n`);
    return 0;
  }
  if (parsed.operation === 'validate') {
    return runValidate(parsed);
  }
  if (parsed.operation === 'compare') {
    return runCompare(parsed, deps);
  }
  return runCreateOrUpdate(parsed, deps);
}

/**
 * Entry point for the `baseline` subcommand family.
 *
 * @returns process exit code (0 success, 1 usage error, 2 operational failure)
 */
export function runBaseline(args: readonly string[], deps: BaselineCliDeps): number {
  // Leading top-level flags mirror the other subcommand families
  // (doctor/explain/plan): `baseline --help` / `baseline --version`.
  if (args.length > 0 && (args[0] === '--help' || args[0] === '-h')) {
    process.stdout.write(`${BASELINE_USAGE}\n`);
    return 0;
  }
  if (args.length > 0 && args[0] === '--version') {
    process.stdout.write(`${deps.version}\n`);
    return 0;
  }

  let parsed: BaselineCliArgs;
  try {
    parsed = parseBaselineArgs(args);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${BASELINE_USAGE}\n`);
      return 1;
    }
    throw error;
  }

  try {
    return runBaselineInner(parsed, deps);
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`checktest: ${error.message}\n\n${BASELINE_USAGE}\n`);
      return 1;
    }
    if (error instanceof BaselineError) {
      process.stderr.write(`checktest: ${error.message}\n`);
      return 2;
    }
    process.stderr.write(`checktest: baseline ${parsed.operation} failed: ${(error as Error).message}\n`);
    return 1;
  }
}
