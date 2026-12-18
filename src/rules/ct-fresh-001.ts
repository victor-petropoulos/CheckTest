/**
 * CT-FRESH-001 — external-artifact-freshness (Phase 3 WP3.4 / CT-INV-10).
 *
 * Descriptive freshness surface, never a quality verdict: when an external
 * coverage/mutation report is supplied, this rule says whether CheckTest can
 * ESTABLISH that the report belongs to the analyzed source revision. It states
 * nothing about whether the tests are good, and it applies no staleness
 * threshold: a stale or undatable report yields INDETERMINATE, never FAIL.
 *
 * Semantics (Jev 2026-11-30 Q1, advisory_pass_indeterminate):
 *   every PRESENT external record KNOWN → PASS (freshness decidable)
 *   any PRESENT record UNKNOWN/mismatched → INDETERMINATE, provider reasons
 *                                          quoted verbatim (joined with '; ')
 *   FAIL → unreachable by construction; no staleness-threshold policy exists
 *          (rp1-candidate-inventory.md:172-175 limitation restated).
 *
 * required_evidence is the PAIR ['line_coverage','mutation_score'] (Jev Q2).
 * Engine interaction (src/core/evaluation.ts:367-421, verified): the step-4
 * completeness gate and step-5 availability gate act only on the rule's metric
 * type. metric = line_coverage here, so a stale/unknown coverage record is
 * stopped by the engine BEFORE the hook and its reason rides the engine text
 * verbatim through suffix(record.reason). A stale/unknown mutation_score record
 * is not the metric and therefore reaches the local hook, which quotes its
 * reason verbatim. An ABSENT required type (e.g. only coverage supplied) stops
 * at step 4 with "required evidence '<type>' is absent from the analysis
 * envelope" → INDETERMINATE, which is the honest shipped behaviour: absent is
 * an absence of evidence. No engine change is made or needed.
 *
 * minimum_evidence_completeness is PARTIAL: a PARTIAL coverage record still
 * carries availability KNOWN (coverage.ts PARTIAL comes only from null line
 * entries), i.e. freshness IS decidable, and freshness is this rule's whole
 * claim; freshness failures are UNAVAILABLE and stay below PARTIAL, still
 * yielding INDETERMINATE with the provider reason.
 */

import { TestType } from '../core/analysis';
import { Availability, CollectionStatus } from '../core/evidence';
import { RuleResult } from '../core/result';
import { RuleMetadata, RuleLocalDecisionContext, RuleStatus } from '../core/rule';

const EXTERNAL_TYPES = ['line_coverage', 'mutation_score'] as const;

export const CT_FRESH_001: RuleMetadata = {
  id: 'CT-FRESH-001',
  name: 'external-artifact-freshness',
  // No 'execution' case exists in derivedAppliesTo (registry.ts), so the
  // category takes the default all-five derivation — the inventory's evidence
  // class for CT-INV-10. The verdict itself is file-level only.
  category: 'execution',
  description:
    'external-artifact-freshness diagnostic: reports whether every supplied external coverage/mutation record carries decidable freshness for the analyzed source revision. Transparency rule: PASS when all present records are KNOWN, INDETERMINATE quoting provider reasons otherwise; never FAILs and applies no staleness policy.',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  required_evidence: ['line_coverage', 'mutation_score'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.PARTIAL,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  // Numeric thresholds are inert: local_decision replaces step 7. They satisfy
  // the registry's strict ordering contract (pass > fail).
  thresholds_inert: true,
  evaluation: { metric: 'line_coverage', pass_at_least: 1, fail_at_most: 0 },
  severity: 'info',
  status: RuleStatus.ACTIVE,
  version: '1.0',
  file_level_only: true,
  local_decision: (context: RuleLocalDecisionContext) => {
    const evidence = context.evidence ?? {};
    const present = EXTERNAL_TYPES.map((type) => evidence[type]).filter((record) => record !== undefined);

    if (present.length === 0) {
      // Defensive: the engine's step-4 presence gate normally fires first.
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_FRESH_001.id}: no external coverage/mutation evidence supplied — freshness undecidable`,
        location: context.location,
        reason_code: 'EXTERNAL_EVIDENCE_MISSING',
        sufficiency: 'INSUFFICIENT',
      };
    }

    const undecidable = present
      .filter((record) => record.availability !== Availability.KNOWN)
      .map(
        (record) => record.reason ?? `${record.type} availability is ${record.availability} with no provider reason`,
      );

    if (undecidable.length > 0) {
      // Transparency rule: no FAIL branch — an undatable artifact is absence
      // of evidence, not a negative finding.
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_FRESH_001.id}: external-artifact freshness undecidable: ${undecidable.join('; ')}`,
        location: context.location,
        reason_code: 'EXTERNAL_FRESHNESS_UNDECIDABLE',
        sufficiency: 'INSUFFICIENT',
      };
    }

    return {
      result: RuleResult.PASS,
      reason: `${CT_FRESH_001.id}: external-artifact freshness decidable — ${present.map((record) => record.type).join(', ')} KNOWN`,
      location: context.location,
      reason_code: 'EXTERNAL_FRESHNESS_DECIDABLE',
      sufficiency: 'SUFFICIENT',
    };
  },
  rationale:
    'Stale or undatable external reports are already flagged UNKNOWN by the coverage and mutation providers (coverage.ts freshness reason; mutation.ts reasonRevision). Surfacing that signal keeps a verdict from resting silently on evidence that may describe a different source revision (rp1-candidate-inventory.md:163-175).',
  limitations:
    'Descriptive freshness surface only: it never says a report is good or bad, never FAILs, and applies no staleness-threshold policy. It covers file-level external evidence; absent artifacts are INDETERMINATE, not a freshness verdict.',
  docsUrl:
    'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/rules/catalog.md#ct-fresh-001--external-artifact-freshness',
};
