/**
 * The rule engine — one ordered evaluator for every rule (plan task 4; SPEC:489-525).
 *
 * Rules are DATA, not code: no rule ships its own evaluator function, so the
 * precedence below cannot drift between rules. The order is fixed and each step
 * short-circuits:
 *
 *   0. FAILED abort          — analysis status FAILED → NO verdict at all (null)
 *   1. UNKNOWN test type     — test type UNKNOWN → INDETERMINATE
 *   2. applicability         — concrete type outside applies_to → N/A
 *   3. analysis status       — UNSUPPORTED → INDETERMINATE
 *   4. rule completeness     — any required evidence below minimum → INDETERMINATE
 *   5. availability          — required evidence not KNOWN → unknown_evidence_policy
 *   6. conflicts             — required evidence in conflict → conflicting_evidence_policy
 *   7. numeric threshold     — value >= pass_at_least → PASS; <= fail_at_most → FAIL
 *
 * Step 0 precedes applicability DELIBERATELY (plan task 4, D2). SPEC:374 ("No
 * rule evaluation occurs; the engine aborts before numeric evaluation") and
 * SPEC:405 ("The engine aborts before rule evaluation; evaluationStatus is
 * FAILED and ruleResults is empty") put the FAILED abort BEFORE rule
 * evaluation, so no UNKNOWN-type INDETERMINATE (step 1) and no applicability
 * N/A (step 2) may fire on a FAILED analysis — both would imply the engine
 * evaluated the rule when it never did.
 *
 * Completeness and availability guards precede the numeric step on purpose:
 * a collected zero is only meaningful when the scan actually completed for the
 * declared scope (SPEC:425, plan A6).
 *
 * Step 7 is ASYMMETRIC in coverage (plan task 4, decision D): when the rule's
 * `minimum_evidence_completeness` admits a PARTIAL record, PASS still stands on
 * it — an incomplete scan can only add to a count, never subtract from one, so a
 * count already at the pass threshold cannot be pulled back below it — while FAIL
 * requires COMPLETE, because a sub-threshold count from an incomplete scan is not
 * a measurement of the declared scope, it is a floor on it. Both shipped rules
 * declare COMPLETE, so neither reaches that branch; the guard is what makes the
 * engine correct for any rule that lowers its minimum.
 *
 * LIFECYCLE (plan task 5.3; D6/D7): a DRAFT rule is EXCLUDED from evaluation
 * unless the caller named it EXPLICITLY (the CLI's `--rule`); a DEPRECATED rule
 * is evaluated by default, exactly like an ACTIVE one, and carries its
 * `deprecatedSince` version on the evaluation envelope.
 *
 * Core is language-agnostic: this module imports enums and shapes only, never
 * `typescript` and never an adapter (KickOff:134, plan §1).
 *
 * UNKNOWN test type is NOT an applicability mismatch: the engine cannot decide
 * whether the rule applies, so it reports INDETERMINATE (SPEC:475-479, plan A3).
 * N/A is reserved for a mismatch between two concrete types (SPEC:469-473).
 */

import { AnalysisOutput, AnalysisStatus, AnalysisSummary, CapabilityStatus, TestIdentity, TestType } from './analysis';
import { Availability, CollectionStatus, EvidenceLocation, EvidenceRecord } from './evidence';
import {
  EvaluationResult,
  EvaluationStatus,
  FindingEvaluation,
  FindingLimitation,
  FindingSufficiency,
  LimitationKind,
  RuleFinding,
  RuleResult,
  TestEvaluation,
} from './result';
import { localDecisionHookFor, RuleLocalDecision, RuleLocalDecisionHook, RuleMetadata, RuleStatus } from './rule';

/** Ordering used only to compare collection statuses against the rule minimum. */
const COVERAGE_RANK: Readonly<Record<CollectionStatus, number>> = {
  [CollectionStatus.COMPLETE]: 3,
  [CollectionStatus.PARTIAL]: 2,
  [CollectionStatus.UNAVAILABLE]: 1,
};

/**
 * The rule ids the caller named EXPLICITLY (the CLI's `--rule` flags).
 *
 * D6 (plan task 5.3): a DRAFT rule is evaluated ONLY when its id is in this
 * set. Every other rule is evaluated by default, so the default set is empty.
 */
export type ExplicitRuleIds = ReadonlySet<string>;

/** No rule was named explicitly — the default for every non-CLI caller. */
const NO_EXPLICIT_RULES: ExplicitRuleIds = new Set<string>();

/**
 * Build one rule's verdict.
 *
 * SELF-CONTAINED FIELDS (plan task 6.1): the finding carries the rule's own
 * documentation (description/rationale/limitations/docsUrl, copied verbatim
 * from the rule's RuleMetadata) so a consumer reading a report never has to
 * resolve the rule registry to learn what the rule checks — or what it does
 * NOT establish. Each key is OMITTED when the rule declares no such metadata
 * (D11: additive, optional, never an empty string).
 *
 * `record` is the evidence record the verdict was decided FROM. It supplies
 * the finding's location and its evidenceStrength (D10) — the strength of the
 * evidence this verdict actually rests on, never a strength borrowed from a
 * sibling record. Omit it when the verdict rests on no record (applicability,
 * UNSUPPORTED, UNKNOWN type, absent evidence): the strength is then ABSENT,
 * because an absent strength is honest and a fabricated one is not.
 */
/** Structured context for guard-driven findings (provenance contract §2.8). */
function evaluationOf(
  applicability: FindingEvaluation['applicability'],
  sufficiency: FindingSufficiency,
  reason_code: string,
  limitations?: FindingLimitation[],
): FindingEvaluation {
  return {
    applicability,
    sufficiency,
    reason_code,
    ...(limitations !== undefined && limitations.length > 0 ? { limitations } : {}),
  };
}

/** One structured limitation entry (provenance contract §2.9). */
function limitation(kind: LimitationKind, reason_code: string, detail?: string): FindingLimitation {
  return { kind, reason_code, ...(detail !== undefined ? { detail } : {}) };
}

/**
 * Availability failure → limitation kind. A stale external artifact carries a
 * freshness reason (revision mismatch/unknown, coverage.ts freshnessReason and
 * mutation.ts reasonRevision), so it reports `stale`; every other unavailable
 * record reports `unavailable`.
 */
function unavailableLimitation(record: EvidenceRecord, reason_code: string): FindingLimitation {
  const reason = record.reason ?? '';
  const stale = /revision (mismatch|unknown)|does not match analyzed revision|freshness cannot be established/i.test(
    reason,
  );
  return limitation(stale ? 'stale' : 'unavailable', reason_code, reason === '' ? undefined : reason);
}

function finding(
  rule: RuleMetadata,
  result: RuleResult,
  reason: string,
  record?: EvidenceRecord,
  location?: EvidenceLocation,
  evaluation?: FindingEvaluation,
): RuleFinding {
  // shortcut: reason is mandatory (result.ts) — a verdict without a reason is not
  // reportable, so every return path below builds one instead of defaulting to ''.
  // Location is appended LAST and only when an evidence record carries one, so
  // no verdict ever fabricates a source position (B7 prerequisite).
  // 5.6: the finding carries the lifecycle status of the rule that produced
  // it, so every consumer of a finding knows which rule state it came from.
  const out: RuleFinding = {
    rule_id: rule.id,
    result,
    reason,
    evidence: [...rule.required_evidence],
    ruleStatus: rule.status,
  };
  if (rule.description !== undefined) {
    out.description = rule.description;
  }
  if (rule.rationale !== undefined) {
    out.rationale = rule.rationale;
  }
  if (rule.limitations !== undefined) {
    out.limitations = rule.limitations;
  }
  if (rule.docsUrl !== undefined) {
    out.docsUrl = rule.docsUrl;
  }
  if (rule.version !== undefined) {
    out.ruleVersion = rule.version;
  }
  if (record !== undefined) {
    // The hook's own location wins over the record's — same rule as before, now
    // expressed as an override rather than a second source of truth.
    const resolved = location ?? record.location;
    if (resolved !== undefined) {
      out.location = resolved;
    }
    // D10: the strength of the evidence this verdict rests on. Copied only when
    // the record carries one — an adapter that does not classify strength yet
    // leaves the field absent rather than defaulting it to a definite level.
    if (record.evidenceStrength !== undefined) {
      out.evidenceStrength = record.evidenceStrength;
    }
  }
  if (evaluation !== undefined) {
    out.evaluation = evaluation;
  }
  return out;
}

/** Fallback reason code for a hook that did not name one (documented result mapping). */
function defaultHookReasonCode(result: RuleResult): string {
  if (result === RuleResult.PASS) return 'THRESHOLD_SATISFIED';
  if (result === RuleResult.FAIL) return 'THRESHOLD_NOT_SATISFIED';
  if (result === RuleResult.N_A) return 'RULE_NOT_APPLICABLE';
  return 'THRESHOLD_INCONCLUSIVE';
}

/**
 * Unit B1 seam: invoke a rule's optional local decision after guards 0-6 and
 * INSTEAD of the numeric step-7 threshold. The context spreads the metric
 * record, so a hook written as `(record) => ...` reads the same fields; the
 * extra `record`, `rule`, `metricRecord`, `evidence` and `summary` properties
 * let a hook cite its rule or inspect the scope without importing engine
 * internals. Returning a RuleResult alone is tolerated for tiny rules; the
 * normal form is `{ result, reason, location? }`.
 */
function localDecision(
  rule: RuleMetadata,
  hook: RuleLocalDecisionHook,
  record: EvidenceRecord,
  scope: ScopeView,
): RuleFinding {
  const context = Object.assign({}, record, {
    rule,
    record,
    metricRecord: record,
    evidence: scope.evidence,
    summary: scope.summary,
  });
  const outcome = hook(context, record, rule);
  if (typeof outcome === 'string') {
    return finding(
      rule,
      outcome,
      `${rule.id}: local decision returned ${outcome}`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'SUFFICIENT', defaultHookReasonCode(outcome)),
    );
  }
  if (outcome === null || typeof outcome !== 'object') {
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: local decision returned no verdict`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'SUFFICIENT', 'THRESHOLD_INCONCLUSIVE'),
    );
  }
  // The hook may return a full RuleFinding (same result/reason/location shape)
  // or a RuleLocalDecision; only the latter carries the optional provenance
  // fields, so read them through the local-decision view.
  const decision = outcome as RuleLocalDecision;
  const reason =
    typeof decision.reason === 'string' && decision.reason.trim() !== ''
      ? decision.reason
      : `${rule.id}: local decision returned ${String(decision.result)}`;
  const out = finding(
    rule,
    decision.result,
    reason,
    record,
    decision.location,
    evaluationOf(
      'APPLICABLE',
      decision.sufficiency ?? 'SUFFICIENT',
      decision.reason_code ?? defaultHookReasonCode(decision.result),
    ),
  );
  // WP3 task 4 (R10): copy the hook's per-finding severity, present-only —
  // a hook that claims no tier leaves the field absent, never a default.
  if (decision.severity !== undefined) {
    out.severity = decision.severity;
  }
  return out;
}

/**
 * Shared step-4 completeness gate: a rule's required evidence must meet its
 * minimum collection status (COVERAGE_RANK order) before any numeric verdict.
 * This is the same comparison made inline at evaluation.ts:219-235: a record
 * exactly AT the rule's minimum is let through.
 *
 * Truth table (coverage × minimum) — rank(coverage) >= rank(minimum):
 *
 *   coverage \ minimum | COMPLETE | PARTIAL | UNAVAILABLE
 *   ------------------+----------+---------+------------
 *   COMPLETE          |   true   |   true  |   true
 *   PARTIAL           |  false   |   true  |   true
 *   UNAVAILABLE       |  false   |  false  |   true
 *
 * Existing guard behavior unchanged: this is a testable projection of the
 * inline check at step 4. (FAIL remains additionally gated at step 7 on
 * COMPLETE coverage, evaluation.ts:297-315.)
 */
export function requiresCompleteForNegativeVerdict(coverage: CollectionStatus, minimum: CollectionStatus): boolean {
  // Step-4 completeness gate: coverage must reach the rule minimum (COVERAGE_RANK).
  return COVERAGE_RANK[coverage] >= COVERAGE_RANK[minimum];
}

/**
 * What the ordered guards need from a scope: its own summary and evidence, plus
 * the subject-level capabilities description used only in the UNSUPPORTED
 * reason (framework detection stays file-scoped — plan task 7). One view type
 * serves both the subject scope and each test scope, so the ordered guards
 * exist in exactly ONE place (D4: two places changing for one reason).
 */
interface ScopeView {
  summary: AnalysisSummary;
  evidence: Record<string, EvidenceRecord>;
  /** Timestamp-free pointer to what the collector could not do (KickOff:246-258). */
  unsupported: string;
  /** Detected framework, when the analysis was UNSUPPORTED due to an unsupported one. */
  framework?: string;
}

/** shortcut: present so the missing-entry case is a real guard, not a crash. */
function lookup(scope: ScopeView, type: string): EvidenceRecord | undefined {
  return scope.evidence[type];
}

/** The subject-level scope: the whole analysis envelope as one view. */
function subjectScope(analysis: AnalysisOutput): ScopeView {
  return {
    summary: analysis.analysis,
    evidence: analysis.evidence,
    unsupported: describe(analysis),
    framework: analysis.subject.framework,
  };
}

/**
 * Public seam: evaluate one rule and report BOTH whether a verdict was reached
 * and what it is (plan task 1, Option2).
 *
 * The status is not derivable from the finding: a FAILED analysis yields
 * `status FAILED` with no finding, which no RuleResult expresses and which an
 * empty findings array would leave ambiguous (SPEC:405). The failed scan stays
 * reportable through `analysisStatus` plus the collector diagnostics on the
 * evidence records — this layer never invents a verdict to cover the abort.
 */
export function evaluateRule(
  rule: RuleMetadata,
  analysis: AnalysisOutput,
  explicitRuleIds: ExplicitRuleIds = NO_EXPLICIT_RULES,
): EvaluationResult {
  const finding = decide(rule, subjectScope(analysis), explicitRuleIds);
  return {
    status: finding === null ? EvaluationStatus.FAILED : EvaluationStatus.EVALUATED,
    finding,
    ...(rule.deprecatedSince !== undefined ? { deprecatedSince: rule.deprecatedSince } : {}),
  };
}

/**
 * Evaluate one rule over EVERY scope of the analysis (plan task 4): ONE entry
 * per `analysis.tests[]` declaration in declaration order, or — when the
 * optional `tests` field is ABSENT (a legacy envelope that carries no per-test
 * records at all, analysis.ts:111-116) — exactly one subject-level entry with
 * `test: null`, keeping every existing consumer's shape.
 *
 * ABSENT and EMPTY are different states and are not collapsed (WP1.1): a
 * SUPPLIED collection holding zero records is a decided fact — the scan ran and
 * located no declaration — so it yields ZERO evaluations and no verdict. The
 * subject-level fallback is for a legacy envelope that never carried the field,
 * never for one that supplied it empty; otherwise a test-quality rule would
 * report a phantom FAIL for a file that declares no test at all.
 *
 * Deterministic: no counters, no clock, no reordering.
 *
 * Each scope runs the SAME ordered guards as `evaluateRule`, so the FAILED
 * abort (step 0) and every evidence guard apply per test, never laundered
 * across declarations.
 */
export function evaluateTests(
  rule: RuleMetadata,
  analysis: AnalysisOutput,
  explicitRuleIds: ExplicitRuleIds = NO_EXPLICIT_RULES,
): TestEvaluation[] {
  const tests = analysis.tests;
  // Framework detection is file-scoped (plan task 7): every test scope of one
  // UNSUPPORTED file shares the subject-level capabilities description.
  const unsupported = describe(analysis);
  // C4: file-level-only rules (CT-MUT-001 mutation_score) never reach a
  // per-declaration scope — mutation evidence is attached to the subject
  // envelope only. Skip per-test scopes so no phantom 'absent' INDETERMINATE
  // rows are emitted; the subject-level verdict is surfaced by
  // evaluationScopes() in the reporter.
  const isFileLevelOnly = rule.file_level_only === true;
  const scopes: Array<{ test: TestIdentity | null; scope: ScopeView }> =
    tests === undefined
      ? [{ test: null, scope: subjectScope(analysis) }]
      : isFileLevelOnly
        ? []
        : tests.map((testScope) => ({
            test: testScope.test,
            scope: {
              summary: testScope.analysis,
              evidence: testScope.evidence,
              unsupported,
              framework: analysis.subject.framework,
            },
          }));

  return scopes.map(({ test, scope }) => {
    const finding = decide(rule, scope, explicitRuleIds);
    return {
      test,
      status: finding === null ? EvaluationStatus.FAILED : EvaluationStatus.EVALUATED,
      finding,
      ...(rule.deprecatedSince !== undefined ? { deprecatedSince: rule.deprecatedSince } : {}),
    };
  });
}

/**
 * Step 4 absent signal-policy metric (ADR-050). Returns `null` for a CLEAN
 * scope with a local_decision hook (caller continues to step 7, which invokes
 * the hook); otherwise the finding that settles the evaluation.
 */
function absentSignalRequired(rule: RuleMetadata, scope: ScopeView, type: string): RuleFinding | null {
  const assertionCount = scope.evidence['assertion_count'];
  const hasUnclassifiedOrUnestablished =
    assertionCount?.unclassified_constructs !== undefined || assertionCount?.unestablished_assertions !== undefined;
  const hasUnknownAvailability = assertionCount !== undefined && assertionCount.availability !== Availability.KNOWN;
  if (hasUnclassifiedOrUnestablished || hasUnknownAvailability) {
    // Unknown scope: route to unknown_evidence_policy using the EXISTING
    // assertion_count record (no synthetic records — use the record if present).
    // The message names the record actually supplied (assertion_count), not the
    // absent metric `type` the record does not carry (F3).
    const detail = hasUnknownAvailability
      ? `availability is UNKNOWN for 'assertion_count'`
      : `'assertion_count' reports unclassified or unestablished constructs`;
    return finding(
      rule,
      rule.unknown_evidence_policy,
      `${rule.id}: unknown scope detected — ${detail} (required '${type}' is absent from the analysis envelope)`,
      assertionCount,
      undefined,
      evaluationOf(
        'APPLICABLE',
        'INSUFFICIENT',
        hasUnknownAvailability ? 'EVIDENCE_UNAVAILABLE' : 'EVIDENCE_INCOMPLETE',
        [
          hasUnknownAvailability
            ? unavailableLimitation(assertionCount as EvidenceRecord, 'EVIDENCE_UNAVAILABLE')
            : limitation('partial', 'EVIDENCE_INCOMPLETE', detail),
        ],
      ),
    );
  }
  if (typeof localDecisionHookFor(rule) !== 'function') {
    // CLEAN SCOPE + no hook → INDETERMINATE (HEAD behavior)
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: required evidence '${type}' is absent from the analysis envelope`,
      undefined,
      undefined,
      evaluationOf('APPLICABLE', 'INSUFFICIENT', 'REQUIRED_EVIDENCE_MISSING', [
        limitation('missing', 'REQUIRED_EVIDENCE_MISSING', `required evidence '${type}' is absent`),
      ]),
    );
  }
  return null;
}

/** Step 4 present-record completeness check for a required-evidence record. */
function presentMetricCompleteness(rule: RuleMetadata, type: string, record: EvidenceRecord): RuleFinding | null {
  if (type !== rule.evaluation.metric) {
    return null;
  }
  const policy = rule.evidence_completeness?.[type] ?? 'rank';
  if (policy === 'signal') {
    const count = typeof record.value === 'number' ? record.value : record.unestablished_assertions?.count;
    if (record.availability !== Availability.KNOWN) {
      return finding(
        rule,
        rule.unknown_evidence_policy,
        `${rule.id}: availability is ${record.availability} for '${type}'${suffix(record.reason)}`,
        record,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'EVIDENCE_UNAVAILABLE', [
          unavailableLimitation(record, 'EVIDENCE_UNAVAILABLE'),
        ]),
      );
    }
    if (!Number.isInteger(count) || (count as number) < 0) {
      return finding(
        rule,
        RuleResult.INDETERMINATE,
        `${rule.id}: signal count for '${type}' is not a finite integer >= 0${suffix(record.reason)}`,
        record,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'EVIDENCE_INCOMPLETE', [
          limitation('partial', 'EVIDENCE_INCOMPLETE', `signal count for '${type}' is not a finite integer >= 0`),
        ]),
      );
    }
    return null;
  }
  if (COVERAGE_RANK[record.coverage.status] < COVERAGE_RANK[rule.minimum_evidence_completeness]) {
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: coverage.status ${record.coverage.status} for '${type}' is below required ${rule.minimum_evidence_completeness}${suffix(record.reason)}`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'INSUFFICIENT', 'EVIDENCE_INCOMPLETE', [
        limitation(
          'partial',
          'EVIDENCE_INCOMPLETE',
          `coverage.status ${record.coverage.status} below required ${rule.minimum_evidence_completeness}`,
        ),
      ]),
    );
  }
  return null;
}

/**
 * Step 5 — availability for the metric type. NOT_APPLICABLE is folded in with
 * UNKNOWN: either way the collector declined to produce a decidable value, so
 * no numeric verdict follows. Signal-policy metric types already had availability
 * verified in step 4.
 */
function metricAvailabilityFinding(rule: RuleMetadata, scope: ScopeView): RuleFinding | null {
  for (const type of rule.required_evidence) {
    if (type !== rule.evaluation.metric) {
      continue;
    }
    const policy = rule.evidence_completeness?.[type] ?? 'rank';
    if (policy === 'signal') {
      continue;
    }
    const record = lookup(scope, type) as EvidenceRecord;
    if (record.availability !== Availability.KNOWN) {
      return finding(
        rule,
        rule.unknown_evidence_policy,
        `${rule.id}: availability is ${record.availability} for '${type}'${suffix(record.reason)}`,
        record,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'EVIDENCE_UNAVAILABLE', [
          unavailableLimitation(record, 'EVIDENCE_UNAVAILABLE'),
        ]),
      );
    }
  }
  return null;
}

/**
 * Step 6 — conflicting evidence. A conflict is not incompleteness (SPEC:366):
 * both values are preserved on the record and the rule's policy decides.
 * Conflict checks run for ALL present required_evidence records, metric or
 * not (the optional chaining keeps a clean-absent metric record from crashing).
 */
function conflictFinding(rule: RuleMetadata, scope: ScopeView): RuleFinding | null {
  for (const type of rule.required_evidence) {
    const record = lookup(scope, type);
    if (record?.conflicts !== undefined && record.conflicts.length > 0) {
      return finding(
        rule,
        rule.conflicting_evidence_policy,
        `${rule.id}: conflicting evidence for '${type}' (${record.conflicts.length} recorded value(s))`,
        record,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'EVIDENCE_CONFLICTING', [
          limitation('ambiguous', 'EVIDENCE_CONFLICTING', `${record.conflicts.length} recorded value(s)`),
        ]),
      );
    }
  }
  return null;
}

/**
 * Step 7 — numeric threshold or local decision hook.
 * ADR-050: absent signal-policy metric + hook → invoke hook with assertion_count record;
 * absent signal-policy metric + no hook → INDETERMINATE.
 */
function thresholdOrHookFinding(rule: RuleMetadata, scope: ScopeView): RuleFinding | null {
  const metric = rule.evaluation.metric;
  const record = lookup(scope, metric);
  if (record === undefined) {
    const policy = rule.evidence_completeness?.[metric] ?? 'rank';
    if (policy === 'signal') {
      const hook = localDecisionHookFor(rule);
      const assertionCount = scope.evidence['assertion_count'];
      if (typeof hook === 'function' && assertionCount !== undefined) {
        return localDecision(rule, hook, assertionCount, scope);
      }
    }
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: metric '${metric}' is absent from the analysis envelope`,
      undefined,
      undefined,
      evaluationOf('APPLICABLE', 'INSUFFICIENT', 'REQUIRED_EVIDENCE_MISSING', [
        limitation('missing', 'REQUIRED_EVIDENCE_MISSING', `metric '${metric}' is absent`),
      ]),
    );
  }

  // Unit B1 seam — a rule may replace ONLY the numeric step 7. Steps 0-6 above
  // have already run, so its local verdict cannot bypass a centralized guard.
  const hook = localDecisionHookFor(rule);
  if (typeof hook === 'function') {
    return localDecision(rule, hook, record, scope);
  }

  const value = record.value;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: '${metric}' value is ${describeValue(value)}, not a number — threshold not applied${suffix(record.reason)}`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'INSUFFICIENT', 'THRESHOLD_INCONCLUSIVE', [
        limitation('ambiguous', 'THRESHOLD_INCONCLUSIVE', `'${metric}' is ${describeValue(value)}, not a number`),
      ]),
    );
  }
  // PASS survives an incomplete scan: the established count is a floor on the real
  // count, so reaching pass_at_least on PARTIAL is the one verdict PARTIAL may buy
  // (asymmetric coverage, decision D).
  if (value >= rule.evaluation.pass_at_least) {
    return finding(
      rule,
      RuleResult.PASS,
      `${rule.id}: ${metric}=${value} >= ${rule.evaluation.pass_at_least}`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'SUFFICIENT', 'THRESHOLD_SATISFIED'),
    );
  }
  if (value <= rule.evaluation.fail_at_most) {
    // Asymmetric coverage (plan task 4 / decision D). The count is the number the
    // collector ESTABLISHED; an incomplete scan leaves the rest of the declared
    // scope unexamined, so this number is a floor, not a measurement. Reporting
    // FAIL from it would fabricate a verdict the scan never proved (SPEC:425).
    if (record.coverage.status !== CollectionStatus.COMPLETE) {
      return finding(
        rule,
        RuleResult.INDETERMINATE,
        `${rule.id}: ${metric}=${value} <= ${rule.evaluation.fail_at_most} but coverage.status ${record.coverage.status} — an incomplete scan cannot prove this count${suffix(record.reason)}`,
        record,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'INCOMPLETE_EVIDENCE_BLOCKS_NEGATIVE', [
          limitation(
            'partial',
            'INCOMPLETE_EVIDENCE_BLOCKS_NEGATIVE',
            `coverage.status ${record.coverage.status} is not COMPLETE`,
          ),
        ]),
      );
    }
    return finding(
      rule,
      RuleResult.FAIL,
      `${rule.id}: ${metric}=${value} <= ${rule.evaluation.fail_at_most}`,
      record,
      undefined,
      evaluationOf('APPLICABLE', 'SUFFICIENT', 'THRESHOLD_NOT_SATISFIED'),
    );
  }
  return finding(
    rule,
    RuleResult.INDETERMINATE,
    `${rule.id}: ${metric}=${value} is between the thresholds (<= ${rule.evaluation.fail_at_most} FAIL, >= ${rule.evaluation.pass_at_least} PASS)`,
    record,
    undefined,
    evaluationOf('APPLICABLE', 'SUFFICIENT', 'THRESHOLD_INCONCLUSIVE'),
  );
}

/**
 * The fixed decision itself. `null` means step 0 aborted the evaluation
 * (analysis FAILED, SPEC:374,405) — the only path that produces no verdict,
 * and the one both public seams map onto EvaluationStatus.FAILED.
 */
function decide(rule: RuleMetadata, scope: ScopeView, explicitRuleIds: ExplicitRuleIds): RuleFinding | null {
  // D6 (plan task 5.3): a DRAFT rule is EXCLUDED unless the caller named it
  // EXPLICITLY (the CLI's --rule). Naming it IS the opt-in: the rule is then
  // evaluated like an ACTIVE one and produces a real verdict. Not naming it
  // keeps the WP1.3 suppression — no verdict, no evidence wiring — and
  // short-circuits before any evidence guard.
  if (rule.status === RuleStatus.DRAFT && !explicitRuleIds.has(rule.id)) return null;
  const { applies_to, required_evidence } = rule;

  // Step 0 — FAILED abort. FIRST, before applicability (plan task 4, D2):
  // SPEC:374/405 abort BEFORE rule evaluation, so no UNKNOWN-type INDETERMINATE
  // (step 1) and no applicability N/A (step 2) may stand in for the abort —
  // both would imply the rule was evaluated when it never was.
  const status = scope.summary.status;
  if (status === AnalysisStatus.FAILED) {
    return null;
  }

  // Step 1 — UNKNOWN test type: not an applicability mismatch (SPEC:475-479).
  const testType = scope.summary.test_type.value;
  if (testType === TestType.UNKNOWN) {
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: test type is UNKNOWN, so applicability cannot be decided (SPEC:475-479)`,
      undefined,
      undefined,
      evaluationOf('UNDETERMINED', 'NOT_EVALUATED', 'TEST_TYPE_UNKNOWN'),
    );
  }

  // Step 2 — applicability: N/A is reserved for two CONCRETE types mismatching.
  if (!applies_to.includes(testType)) {
    return finding(
      rule,
      RuleResult.N_A,
      `${rule.id}: applicability mismatch — test type ${testType} is outside applies_to [${applies_to.join(', ')}]`,
      undefined,
      undefined,
      evaluationOf('NOT_APPLICABLE', 'NOT_EVALUATED', 'RULE_NOT_APPLICABLE'),
    );
  }

  // Step 3 — analysis status UNSUPPORTED (after applicability: an inapplicable
  // concrete type is a decided N/A, not an undecidable analysis).
  if (status === AnalysisStatus.UNSUPPORTED) {
    const frameworkSuffix = scope.framework === undefined ? '' : ` (detected framework: ${scope.framework})`;
    return finding(
      rule,
      RuleResult.INDETERMINATE,
      `${rule.id}: analysis status UNSUPPORTED${frameworkSuffix} — ${scope.unsupported}`,
      undefined,
      undefined,
      evaluationOf('APPLICABLE', 'NOT_EVALUATED', 'ANALYSIS_UNSUPPORTED', [
        limitation('unsupported', 'ANALYSIS_UNSUPPORTED', scope.unsupported),
      ]),
    );
  }

  // Step 4 — rule-level completeness: required evidence must meet the minimum.
  // A record exactly AT the rule's minimum is let through; whether step 7 may
  // return PASS or FAIL on it is decided there, not here (asymmetric coverage).
  //
  // Per-type completeness policy (ADR-035 amendment 2026-11-18): a type marked
  // 'signal' uses presence-and-count semantics (record present + availability
  // KNOWN + finite integer count >= 0) and skips the COVERAGE_RANK ladder;
  // the default 'rank' keeps the existing comparison. Only the rule's metric
  // type is completeness-gated here; other required types (e.g. assertion_count
  // on CT-INT-003) contribute presence (above) and conflicts (step 6) only,
  // so a recognized-but-unestablished assertion reaches the FAIL hook instead
  // of being blocked by the assertion_count coverage rank.
  //
  // ADR-050: absent signal-policy metric = count 0 (present-only semantics).
  // Signal-policy absent record handling:
  // - UNKNOWN SCOPE (unclassified_constructs or unestablished_assertions present on
  //   assertion_count, OR assertion_count availability !== KNOWN) → INDETERMINATE
  //   via unknown_evidence_policy, using EXISTING assertion_count record.
  // - CLEAN SCOPE + hook → continue (step 7 invokes hook)
  // - CLEAN SCOPE + no hook → INDETERMINATE (HEAD behavior)
  for (const type of required_evidence) {
    const record = lookup(scope, type);
    if (record === undefined) {
      const policy = rule.evidence_completeness?.[type] ?? 'rank';
      if (policy === 'signal' && type === rule.evaluation.metric) {
        const outcome = absentSignalRequired(rule, scope, type);
        if (outcome !== null) {
          return outcome;
        }
        // CLEAN SCOPE + hook → continue to step 7 which will invoke the hook
        continue;
      }
      return finding(
        rule,
        RuleResult.INDETERMINATE,
        `${rule.id}: required evidence '${type}' is absent from the analysis envelope`,
        undefined,
        undefined,
        evaluationOf('APPLICABLE', 'INSUFFICIENT', 'REQUIRED_EVIDENCE_MISSING', [
          limitation('missing', 'REQUIRED_EVIDENCE_MISSING', `required evidence '${type}' is absent`),
        ]),
      );
    }
    const outcome = presentMetricCompleteness(rule, type, record);
    if (outcome !== null) {
      return outcome;
    }
  }

  // Step 5 — availability.
  const availabilityOutcome = metricAvailabilityFinding(rule, scope);
  if (availabilityOutcome !== null) {
    return availabilityOutcome;
  }

  // Step 6 — conflicting evidence.
  const conflictOutcome = conflictFinding(rule, scope);
  if (conflictOutcome !== null) {
    return conflictOutcome;
  }

  // Step 7 — numeric threshold or local decision hook.
  return thresholdOrHookFinding(rule, scope);
}

function suffix(reason: string | undefined): string {
  return reason === undefined ? '' : ` (${reason})`;
}

function describeValue(value: unknown): string {
  return value === undefined ? 'undefined' : typeof value;
}

/** Short, timestamp-free pointer to what the collector could not do (KickOff:246-258). */
function describe(analysis: AnalysisOutput): string {
  const unsupported = Object.entries(analysis.capabilities)
    .filter(([, capability]) => capability !== CapabilityStatus.AVAILABLE)
    .map(([name]) => name);
  return unsupported.length === 0
    ? 'no capability is AVAILABLE'
    : `capabilities not AVAILABLE: ${unsupported.join(', ')}`;
}
