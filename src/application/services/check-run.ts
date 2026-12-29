/**
 * Check runner (WP-02 task 7): the CLI check pipeline, moved out of src/cli.ts
 * onto the composed CheckApplication service.
 *
 * `createCheckRunner()` binds the pipeline to one composed application (adapter
 * registry + rule registry + service) plus the adapter-specific string values
 * the generic service cannot know (the evidence key the TSX parse warning reads
 * and the adapter id the coverage provider applies to). Collection and rule
 * evaluation run INSIDE `application.service.execute()` (D13 exercised path);
 * this module keeps the CLI-owned layers around it: dispatch resolution,
 * dispatch-provenance stamping, external evidence providers, policy, report
 * serialization, provenance sidecar and run log.
 */

import { existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname, join } from 'path';

import type { AdapterResolution } from '../../adapters/registry';
import { resolveAdapter, type AdapterRegistry } from '../../adapters/registry';
import { TestType, type AnalysisOutput } from '../../core/analysis';
import { applyConfigToRule, UsageError, type CheckTestConfig } from '../../core/config';
import { evaluateRule } from '../../core/evaluation';
import type { RuleMetadata } from '../../core/rule';
import { EvaluationStatus, type TestEvaluation } from '../../core/result';
import type { RuleRegistry } from '../../rules/registry';
import { buildConfigContext, toJson, type ReportExtras } from '../../reporters/json';
import { toSarifRuns } from '../../reporters/sarif';
import { toHtml, type BaselineViewInput } from '../../reporters/html';
import { toMarkdown } from '../../reporters/markdown';
import { compareBaselines, type Baseline } from '../../baseline';
import { buildBaseline, type BaselineCheckRun } from '../../baseline/cli';
import { buildProvenanceManifest, writeProvenanceManifest, type DecidedBy } from '../../provenance';
import { resolveLogRoot, writeRunLog, type RunLogLimits } from '../../runlog';
import { buildPolicyInput, evaluatePolicy, formatPolicyDisclosure, type PolicyEvaluation } from '../../policy';
import type { CheckApplication } from './check-application';
import { applyEvidenceProviders, tsxParseWarning } from './evidence-providers';

/** A dispatch failure: no adapter matched the test file (ADR-034). */
export class UnsupportedDispatchError extends UsageError {}

const FORMAT_JSON = 'json';
const FORMAT_SARIF = 'sarif';
const FORMAT_HTML = 'html';
const FORMAT_MARKDOWN = 'markdown';

export interface CheckRunOptions {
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

export interface CheckRunResult {
  report: string;
  exitCode: number;
  warning?: string;
  policy?: PolicyEvaluation;
}

/** Structural application shape the runner needs (satisfied by ApplicationDependencies). */
export interface CheckRunnerApplication {
  readonly adapters: AdapterRegistry;
  readonly rules: RuleRegistry;
  readonly service: CheckApplication;
}

export interface CheckRunnerDependencies {
  readonly application: CheckRunnerApplication;
  /** Evidence key the TSX parse warning reads (EVIDENCE_ASSERTION_COUNT in the CLI). */
  readonly assertionEvidenceKey: string;
  /** Adapter id the coverage evidence provider applies to (the CLI's TS adapter id). */
  readonly coverageEvidenceAdapterId: string;
  /** CheckTest version used when projecting `--baseline` view comparisons. */
  readonly version: string;
}

export type CheckRunner = (options: CheckRunOptions) => CheckRunResult;

/**
 * Resolve the adapter for a test path and fail loudly when dispatch is
 * unsupported. ADR-034 precedence (flag > manifest > extension) with
 * real-filesystem manifest checks against the injected registry.
 */
export function resolveAnalysisAdapter(
  adapters: AdapterRegistry,
  testPath: string,
  adapterFlag: string | undefined,
): { resolution: AdapterResolution; adapterId: string } {
  const resolution = resolveAdapter(
    testPath,
    { adapter: adapterFlag },
    { manifestExists: (name) => existsSync(name) },
    adapters,
  );
  // The registry pairs a null adapterId with decidedBy 'unsupported', so both
  // conditions name the same outcome — the guard rejects the unsupported pair.
  if (resolution.adapterId === null || resolution.decidedBy === 'unsupported') {
    throw new UnsupportedDispatchError(`UNSUPPORTED: no adapter matched for ${testPath}`);
  }
  return { resolution, adapterId: resolution.adapterId };
}

/** Validate every named rule up front (extracted from runAnalysis, backlog #5). */
function validateNamedRules(rules: RuleRegistry, ruleIds: readonly string[]): void {
  for (const rid of ruleIds) {
    if (rules.getRule(rid) === undefined) {
      throw new UsageError(`unknown --rule '${rid}'`);
    }
  }
}

function writeProvenanceIfRequested(
  options: CheckRunOptions,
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

/** Per-rule evaluation unit extracted from runAnalysis (U7 follow-up, crap reduction). */
interface RuleRun {
  rule: RuleMetadata;
  evaluation: ReturnType<typeof evaluateRule>;
  scopes: readonly TestEvaluation[];
}

function buildRuleReports(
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
 * Optional report-envelope provenance context (provenance contract §2.1/§2.7):
 * caller-supplied repository revision plus a deterministic fingerprint over the
 * effective configuration. No env, secrets, raw argv, or absolute paths.
 */
function reportExtras(options: CheckRunOptions, analysis: AnalysisOutput, rules: readonly string[]): ReportExtras {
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

/**
 * Build the view-only baseline comparison for `check --baseline` from the
 * loaded baseline and the current JSON report, reusing the same projection
 * (`buildBaseline`) and comparison engine (`compareBaselines`) as
 * `baseline compare` — no second comparison engine.
 */
function buildBaselineViewInput(
  options: CheckRunOptions,
  jsonReport: string,
  runs: RuleRun[],
  version: string,
  application: CheckRunnerApplication,
): BaselineViewInput | undefined {
  if (options.baseline === undefined) return undefined;
  const currentRun: BaselineCheckRun = { report: jsonReport, rules: runs.map((r) => r.rule.id) };
  const current = buildBaseline(currentRun, undefined, {
    version,
    rules: application.rules,
    adapters: application.adapters,
  });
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
function serializeJsonEnvelope(
  options: CheckRunOptions,
  analysis: AnalysisOutput,
  runs: RuleRun[],
  first: RuleRun,
): string {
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
 * Serialize the report for the selected format (extracted from runAnalysis,
 * backlog #5). Format is a pure serialization choice on the SAME evaluation:
 * SARIF is additive and takes precedence; JSON remains the default and stays
 * byte-unchanged.
 */
function serializeReport(
  options: CheckRunOptions,
  analysis: AnalysisOutput,
  runs: RuleRun[],
  first: RuleRun,
  version: string,
  application: CheckRunnerApplication,
  policy?: PolicyEvaluation,
): string {
  if (options.format === FORMAT_SARIF) {
    // One SARIF run per named rule, in named order (additive): a single-rule
    // run stays the exact one-run log the goldens pin byte-for-byte.
    return toSarifRuns(
      analysis,
      runs.map((r) => ({ rule: r.rule, evaluation: r.evaluation, evaluations: r.scopes })),
      version,
    );
  }
  const jsonReport = serializeJsonEnvelope(options, analysis, runs, first);
  if (options.format === FORMAT_HTML || options.format === FORMAT_MARKDOWN) {
    // P6.2: presentation-only reports over the same JSON envelope + recorded
    // policy. P6.4 (D-20261218-6): an explicit --baseline embeds the in-process
    // P3.3/P3.4 comparison into the view only — no envelope field, no exit-code
    // change; absent --baseline keeps the "no baseline supplied" state.
    const baseline = buildBaselineViewInput(options, jsonReport, runs, version, application);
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

/** `--log-max` / `--log-retention` as a runlog limits object; both omitted = unlimited. */
function logLimits(options: CheckRunOptions): RunLogLimits {
  return { maxBytes: options.logMax, retention: options.logRetention };
}

/**
 * T3 verdict-path log hook: write the run log for a verdict report. The logged
 * artifact is the FULL JSON report even when stdout is SARIF, so the index
 * fields are read back off that JSON (summary, statuses, adapter) — the log
 * agrees with the report it describes. `writeRunLog` never throws.
 */
function writeVerdictRunLog(
  options: CheckRunOptions,
  analysis: AnalysisOutput,
  runs: RuleRun[],
  first: RuleRun,
  version: string,
  application: CheckRunnerApplication,
  exitCode: number,
): string | undefined {
  const logReport = serializeReport({ ...options, format: FORMAT_JSON }, analysis, runs, first, version, application);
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

function runCheck(
  options: CheckRunOptions,
  application: CheckRunnerApplication,
  assertionEvidenceKey: string,
  coverageEvidenceAdapterId: string,
  version: string,
): CheckRunResult {
  validateNamedRules(application.rules, options.rules);
  const { resolution, adapterId } = resolveAnalysisAdapter(application.adapters, options.test, options.adapter);
  // Adapter-owned coverage (python) establishes report freshness against the
  // analyzed revision. Thread ONLY an explicitly supplied revision
  // (--source-revision or the config key); never git-detect a default
  // (D-20261112-6). Absent a coverage report the option stays unset (inert).
  const analyzedRevision =
    options.coverageReport !== undefined ? (options.sourceRevision ?? options.config?.sourceRevision) : undefined;
  // §10 declared framework override (P2-12): the explicit --framework flag
  // beats the config key. TS-adapter-local per WP-03 OQ-1 (absent from shared
  // `AdapterOptions`): it rides in this pass-through bag unchanged (CheckApplication
  // forwards `request.adapterOptions` as-is) and is read only by typescriptAdapter
  // via its local `TypeScriptAdapterOptions` — no new service field.
  const frameworkOverride = options.framework ?? options.config?.frameworkOverride;
  const adapterOptions = {
    declaredType: options.type,
    ...(frameworkOverride !== undefined ? { frameworkOverride } : {}),
    ...(options.coverageReport !== undefined ? { coverageReport: options.coverageReport } : {}),
    ...(options.coverageMap !== undefined ? { coverageMap: options.coverageMap } : {}),
    ...(options.perTestRun !== undefined ? { perTestRun: options.perTestRun } : {}),
    ...(analyzedRevision !== undefined ? { analyzedRevision } : {}),
  };
  // D6 (plan task 5.3): the rule ids the user named EXPLICITLY. A DRAFT rule
  // is evaluated only when its id is in this set; the default run names none,
  // so a draft rule stays excluded unless --rule opts in.
  const explicitRuleIds: ReadonlySet<string> =
    options.ruleExplicit === true ? new Set(options.rules) : new Set<string>();
  let warning: string | undefined;
  const response = application.service.execute({
    testPath: options.test,
    adapterId,
    ruleIds: options.rules,
    adapterOptions,
    explicitRuleIds: [...explicitRuleIds],
    resolveRule: (rule) => {
      const override = options.config?.rules?.[rule.id];
      return override === undefined ? rule : applyConfigToRule(rule, override);
    },
    transformAnalysis: (collected) => {
      // Computed before the providers below rewrite the envelope, so the
      // warning reads the collector's own parse-diagnostics reason verbatim.
      warning = tsxParseWarning(options.test, collected, assertionEvidenceKey);
      // ADR-035: the dispatch decision rides on the envelope, so a consumer can
      // reconstruct WHY this adapter ran, not just WHICH one.
      collected.adapter = resolution.adapterId as string;
      collected.decidedBy = resolution.decidedBy as 'flag' | 'manifest' | 'extension';
      // Manifest-declared framework provenance: when dispatch decidedBy=manifest,
      // surface framework declared in nearest package.json.
      const mf = resolveManifestFramework(options.test, collected.subject.framework, resolution.decidedBy);
      if (mf !== undefined) collected.subject.manifestFramework = mf;
      return applyEvidenceProviders(options, collected, resolution.adapterId as string, coverageEvidenceAdapterId);
    },
  });
  const analysis = response.analysis;
  const runs: RuleRun[] = response.ruleEvaluations.map((entry) => ({
    rule: entry.rule,
    evaluation: entry.evaluation,
    scopes: entry.scopes,
  }));
  const first = runs[0];
  // Policy boundary (docs/policy-contract.md; ADR-054): one call at the
  // result/exit boundary. The policy layer only READS analysis/runs and
  // returns a disposition + exit code; the serialized report is untouched.
  // Evaluated before serialization so the html/markdown views can surface the
  // recorded disposition in their separate policy section (P6.2 §6).
  const policyConfig = options.config?.policy;
  const policyEvaluation =
    policyConfig === undefined ? undefined : evaluatePolicy(policyConfig, buildPolicyInput(analysis, runs));
  const report = serializeReport(options, analysis, runs, first, version, application, policyEvaluation);
  // Exit code maps on the SET of scope evaluations; the full rationale (UD-8
  // no-tests bucket, FAILED-first order) lives on computeExitCode.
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
      logWarning = writeVerdictRunLog(options, analysis, runs, first, version, application, exitCode);
    } catch (error) {
      logWarning = `checktest: warning: could not write run log: ${(error as Error).message}`;
    }
  }
  // Policy disclosure is visible on stderr whenever a condition matched (even
  // disposition CLEAR). Clean policy runs stay silent; no-policy runs unchanged.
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

/** Factory: bind the check pipeline to one composed application. */
export function createCheckRunner(dependencies: CheckRunnerDependencies): CheckRunner {
  const { application, assertionEvidenceKey, coverageEvidenceAdapterId, version } = dependencies;
  return (options: CheckRunOptions) =>
    runCheck(options, application, assertionEvidenceKey, coverageEvidenceAdapterId, version);
}
