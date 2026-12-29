/**
 * Command-line argument parsing for `check` (extracted verbatim from the CLI
 * entry point, which now lives in src/cli/index.ts).
 */
import type { CheckRunOptions } from '../application/services';
import { TestType } from '../core/analysis';
import { loadConfig, UsageError } from '../core/config';
import { BaselineError, readAndValidateBaseline } from '../baseline';
import type { RuleRegistry } from '../rules/registry';

/** Check options (defined with the pipeline in check-run.ts). */
export type Options = CheckRunOptions;

/** Report formats. JSON stays the default and byte-unchanged; SARIF is additive. */
export const FORMAT_JSON = 'json';
const FORMAT_SARIF = 'sarif';
const FORMAT_HTML = 'html';
const FORMAT_MARKDOWN = 'markdown';
const FORMATS: readonly string[] = [FORMAT_JSON, FORMAT_SARIF, FORMAT_HTML, FORMAT_MARKDOWN];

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
export function configurableRuleIds(rules: RuleRegistry): string[] {
  return rules
    .allRules()
    .map((rule) => rule.id)
    .filter((id) => id !== 'CT-EXC-001');
}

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
export function handleValueLessFlag(flag: string, options: Options, rules: RuleRegistry): boolean {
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
export function parseDeclaredRevision(flag: string, value: string): string {
  if (!isValidGitRevision(value)) {
    throw new UsageError(`invalid ${flag} '${value}'; expected a git revision (SHA or tag) or 'unknown'`);
  }
  return value;
}

/**
 * Validate a positive-integer value shared by --log-max and --log-retention.
 * Interpolating the flag name keeps each error message byte-identical.
 */
export function parsePositiveInt(flag: string, value: string): number {
  if (!/^\d+$/.test(value) || Number(value) <= 0) {
    throw new UsageError(`invalid ${flag} '${value}'; expected a positive integer`);
  }
  return Number(value);
}

/**
 * Post-loop invariants: --test is required, and an omitted --rule defaults to
 * CT-INT-001 (as an implicit default, so ruleExplicit stays false).
 */
export function finalizeOptions(options: Options, rules: RuleRegistry): void {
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

export function parseArgs(argv: readonly string[], rules: RuleRegistry): Options {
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

export function isTestType(value: string): value is TestType {
  return (Object.values(TestType) as string[]).includes(value);
}
