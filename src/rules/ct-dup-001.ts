/**
 * CT-DUP-001 — duplicate-assertion-candidate, UNREGISTERED PROTOTYPE
 * (docs/rules/ct-dup-001-contract.md; ADR-058; WP3 task 9).
 *
 * NOT A PRODUCTION CAPABILITY. The rule is exported here and registered
 * NOWHERE: no `registerRule` call for it in src/cli.ts `main()`, none in
 * tests/integration/fixtures.test.ts, no conformance wiring (contract §8;
 * CT-DEMO-001 pattern, pinned by tests/rules/gate-repro-ct-dup.test.ts).
 * `status: RuleStatus.DRAFT` is the closest RuleStatus to the contract's
 * UNREGISTERED state (§3.3/§4): a DRAFT rule is excluded from any default run
 * and evaluated only when named explicitly. Promotion is deferred (R7/R11).
 *
 * Textual repetition ONLY (ruling R7): within ONE test declaration, a
 * fingerprint is the exact source text of a repeated assertion expression. No
 * semantic-redundancy inference, no canonicalization, no control-flow / loop /
 * helper analysis, no cross-test comparison, TypeScript only (R11).
 *
 * Verdict semantics (contract §3.2 — reduced, NO FAIL PATH):
 *   PASS + severity 'info' — an exact repeated fingerprint: an INFORMATIONAL
 *        finding naming the fingerprint, its occurrence count and every
 *        occurrence location. Never a claim that a test is wrong.
 *   PASS (no finding severity) — no repeated fingerprint (field absent;
 *        present-only evidence, contract §2).
 *   INDETERMINATE — the additive field is present but malformed (never a
 *        silent PASS), or a shared engine guard fires before the hook
 *        (coverage below COMPLETE, availability not KNOWN, conflicts).
 *   FAIL — never produced: no branch of this rule returns FAIL.
 *   N/A — no declaration to inspect (zero evaluations from evaluateTests).
 *
 * shortcut: the fingerprint evidence (`duplicate_assertion_candidate`, an
 * additive present-only field on the per-declaration `assertion_count` record)
 * is not produced by any collector yet (contract §2.2), so the field is read
 * structurally here and supplied only by the test-only harness
 * (tests/rules/ct-dup-001.test.ts). Upgrade only on promotion, which requires
 * real collector evidence, a false-positive challenge set and ADR-058's
 * promotion criteria.
 */

import { TestType } from '../core/analysis';
import { CollectionStatus, EvidenceLocation, EvidenceRecord } from '../core/evidence';
import { FindingSeverity, RuleResult } from '../core/result';
import { RuleMetadata, RuleStatus } from '../core/rule';

/**
 * The additive evidence sub-record the prototype reads (contract §2): one per
 * repeated fingerprint, on the per-declaration `assertion_count` record.
 */
export interface DuplicateAssertionCandidate {
  /** Exact repeated assertion-expression source text. */
  fingerprint: string;
  /** Occurrence count of that exact text in the declaration — always >= 2. */
  occurrences: number;
  /** One location per occurrence, in source order. */
  locations: EvidenceLocation[];
}

/** What one structural read of the additive field established. */
type CandidateEvidence =
  | { state: 'absent' }
  | { state: 'malformed'; detail: string }
  | { state: 'repeated'; candidates: DuplicateAssertionCandidate[] };

/** The informational tier this rule's finding claims (WP3 task 4 carrier). */
const INFO_SEVERITY: FindingSeverity = 'info';

function isLocation(value: unknown): value is EvidenceLocation {
  const location = value as EvidenceLocation | null;
  return (
    location !== null &&
    typeof location === 'object' &&
    typeof location.file === 'string' &&
    Number.isInteger(location.line)
  );
}

/** Why one candidate entry is unusable, or null when it is well-formed. */
function candidateProblem(value: unknown): string | null {
  if (value === null || typeof value !== 'object') {
    return 'candidate entry is not an object';
  }
  const candidate = value as DuplicateAssertionCandidate;
  if (typeof candidate.fingerprint !== 'string' || candidate.fingerprint.trim() === '') {
    return 'fingerprint must be a non-empty string';
  }
  if (!Number.isInteger(candidate.occurrences) || candidate.occurrences < 2) {
    return 'occurrences must be an integer >= 2';
  }
  if (
    !Array.isArray(candidate.locations) ||
    candidate.locations.length !== candidate.occurrences ||
    !candidate.locations.every(isLocation)
  ) {
    return 'locations must hold exactly one valid location per occurrence';
  }
  return null;
}

/** Structural read of the present-only additive field (not on EvidenceRecord yet). */
function readCandidateEvidence(record: EvidenceRecord): CandidateEvidence {
  const raw = (record as EvidenceRecord & { duplicate_assertion_candidate?: unknown }).duplicate_assertion_candidate;
  if (raw === undefined) {
    return { state: 'absent' };
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    return { state: 'malformed', detail: 'duplicate_assertion_candidate must be a non-empty array (present-only)' };
  }
  for (const entry of raw) {
    const problem = candidateProblem(entry);
    if (problem !== null) {
      return { state: 'malformed', detail: problem };
    }
  }
  return { state: 'repeated', candidates: raw as DuplicateAssertionCandidate[] };
}

function formatLocation(location: EvidenceLocation): string {
  return location.column === undefined
    ? `${location.file}:${location.line}`
    : `${location.file}:${location.line}:${location.column}`;
}

function describeCandidate(candidate: DuplicateAssertionCandidate): string {
  return `"${candidate.fingerprint}" x${candidate.occurrences} at ${candidate.locations.map(formatLocation).join(', ')}`;
}

export const CT_DUP_001: RuleMetadata = {
  id: 'CT-DUP-001',
  name: 'duplicate-assertion-candidate',
  category: 'integrity',
  description:
    'Reports, per test declaration, assertion expressions whose exact source text repeats inside that declaration — a textual repetition candidate, never a semantic-redundancy claim and never a FAIL. UNREGISTERED prototype (ADR-058).',
  applies_to: [TestType.UNIT, TestType.COMPONENT, TestType.INTEGRATION, TestType.CONTRACT, TestType.E2E],
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  // Numeric thresholds are inert: local_decision replaces step 7, and
  // fail_at_most is -1 so even the numeric path could never FAIL.
  thresholds_inert: true,
  evaluation: { metric: 'assertion_count', pass_at_least: 0, fail_at_most: -1 },
  severity: 'info',
  // Unregistered prototype: DRAFT is the closest lifecycle state (excluded from
  // default runs, opt-in only). No registerRule call exists anywhere for it.
  status: RuleStatus.DRAFT,
  version: '1.0',
  local_decision: (context) => {
    const record = context.record ?? context;
    const evidence = readCandidateEvidence(record);

    if (evidence.state === 'malformed') {
      return {
        result: RuleResult.INDETERMINATE,
        reason: `${CT_DUP_001.id}: duplicate_assertion_candidate evidence is malformed (${evidence.detail}) — repetition cannot be established`,
        location: record.location,
        sufficiency: 'INSUFFICIENT',
      };
    }

    if (evidence.state === 'absent') {
      return {
        result: RuleResult.PASS,
        reason: `${CT_DUP_001.id}: no repeated assertion-expression fingerprint in this declaration — textual repetition only`,
        location: record.location,
        sufficiency: 'SUFFICIENT',
      };
    }

    // Informational finding ONLY — never FAIL (contract §3.2).
    return {
      result: RuleResult.PASS,
      severity: INFO_SEVERITY,
      reason: `${CT_DUP_001.id}: textual repetition candidate (not a semantic-redundancy claim) — ${evidence.candidates.map(describeCandidate).join('; ')}`,
      location: record.location ?? evidence.candidates[0].locations[0],
      sufficiency: 'SUFFICIENT',
    };
  },
  rationale:
    'A repeated assertion expression in one declaration is cheap to observe from source text and records a reviewable candidate; the roadmap scopes it as an unregistered prototype until usefulness and precision are demonstrated (ADR-058).',
  limitations:
    'Textual repetition only — no semantic-redundancy claim, no canonicalization, no control-flow/loop/helper analysis, no cross-test or cross-file comparison, TypeScript only (R7/R11). A repetition separated by a state change or inside a loop is still reported (known false positives). Malformed candidate evidence is INDETERMINATE, never a silent PASS. Never FAILs; unregistered, so it produces no verdict in default runs and promotion is deferred.',
  docsUrl: 'https://github.com/victor-petropoulos/CheckTest/blob/main/docs/rules/ct-dup-001-contract.md',
};
