/**
 * Generic CheckApplication service (WP-02 task 4; roadmap §10).
 *
 * Orchestrates one check from the injected registries: resolve the adapter,
 * collect its AnalysisOutput, evaluate the requested rules, and wrap the
 * analysis into the response report string. Registries arrive through the
 * constructor — this module imports NO concrete adapters, NO concrete rules,
 * NO providers, NO reporters (§7.2 generic-services rule).
 *
 * Roadmap §10 illustrative shape has 4 dependency fields (adapters, rules,
 * providers, reporters); providers and reporters are plain functions, not
 * registries, so the plan's 2-field CheckApplicationDependencies is used
 * (mismatch #2, docs/superpowers/plans/2026-12-26-wp02-composition.md).
 */

import type { AdapterOptions } from '../../adapters/adapter';
import type { AdapterRegistry } from '../../adapters/registry';
import type { AnalysisOutput } from '../../core/analysis';
import { UsageError } from '../../core/config';
import { evaluateRule, evaluateTests } from '../../core/evaluation';
import type { RuleMetadata } from '../../core/rule';
import type { EvaluationResult, TestEvaluation } from '../../core/result';
import type { RuleRegistry } from '../../rules/registry';

export interface CheckApplicationDependencies {
  adapters: AdapterRegistry;
  rules: RuleRegistry;
}

/** Typed request replacing raw argv (parseArgs stays in the CLI dispatcher). */
export interface CheckRequest {
  /** Test file handed to the adapter's collectAnalysis. */
  readonly testPath: string;
  /** Registered adapter id to dispatch to (explicit flag layer, ADR-034). */
  readonly adapterId: string;
  /** Rule ids to evaluate; each must be registered in the injected RuleRegistry. */
  readonly ruleIds: readonly string[];
  /** Adapter collection options, passed through unchanged. */
  readonly adapterOptions?: AdapterOptions;
  /** Rule ids named explicitly by the caller (DRAFT opt-in, D6). */
  readonly explicitRuleIds?: readonly string[];
  /**
   * Optional hook applied to a registered rule before evaluation (e.g. a
   * config threshold/severity overlay). Generic: the caller supplies the
   * transform; the service knows nothing about config formats.
   */
  readonly resolveRule?: (rule: RuleMetadata) => RuleMetadata;
  /**
   * Optional hook applied to the collected analysis before evaluation (e.g.
   * dispatch provenance stamping + report-backed evidence providers). Generic:
   * the caller owns the transform.
   */
  readonly transformAnalysis?: (analysis: AnalysisOutput) => AnalysisOutput;
}

/** One rule's subject-level evaluation plus its per-scope evaluations. */
export interface CheckRuleEvaluation {
  readonly rule: RuleMetadata;
  readonly evaluation: EvaluationResult;
  readonly scopes: readonly TestEvaluation[];
}

/** Thin pass-through wrapper: AnalysisOutput + rule evaluations + report string. */
export interface CheckResponse {
  readonly analysis: AnalysisOutput;
  readonly ruleEvaluations: readonly CheckRuleEvaluation[];
  readonly report: string;
}

export class CheckApplication {
  constructor(private readonly dependencies: CheckApplicationDependencies) {}

  execute(request: CheckRequest): CheckResponse {
    const analysis = this.collectAnalysis(request);
    const explicitRuleIds: ReadonlySet<string> = new Set(request.explicitRuleIds ?? []);
    const ruleEvaluations = request.ruleIds.map((ruleId) =>
      this.evaluate(ruleId, analysis, explicitRuleIds, request.resolveRule),
    );
    return { analysis, ruleEvaluations, report: JSON.stringify(analysis) };
  }

  /**
   * Resolve the requested adapter, collect its AnalysisOutput, and apply the
   * request's optional analysis transform. Read-only probes (e.g. `plan`) use
   * this directly; `execute` layers rule evaluation on top.
   */
  collectAnalysis(
    request: Pick<CheckRequest, 'testPath' | 'adapterId' | 'adapterOptions' | 'transformAnalysis'>,
  ): AnalysisOutput {
    const adapter = this.dependencies.adapters.get(request.adapterId);
    if (adapter === undefined) {
      throw new Error(`Unsupported adapter: ${request.adapterId}`);
    }
    const collected = adapter.collectAnalysis(request.testPath, request.adapterOptions);
    return request.transformAnalysis === undefined ? collected : request.transformAnalysis(collected);
  }

  private evaluate(
    ruleId: string,
    analysis: AnalysisOutput,
    explicitRuleIds: ReadonlySet<string>,
    resolveRule?: (rule: RuleMetadata) => RuleMetadata,
  ): CheckRuleEvaluation {
    const registered = this.dependencies.rules.getRule(ruleId);
    if (registered === undefined) {
      throw new UsageError(`unknown --rule '${ruleId}'`);
    }
    const rule = resolveRule === undefined ? registered : resolveRule(registered);
    return {
      rule,
      evaluation: evaluateRule(rule, analysis, explicitRuleIds),
      scopes: evaluateTests(rule, analysis, explicitRuleIds),
    };
  }
}
