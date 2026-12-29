/**
 * Normalized evidence contract (plan task 2; SPEC:285-425).
 *
 * Core is language-agnostic: this module must never import `typescript`.
 * Adapters (src/adapters/*) produce these records; the engine (src/core/evaluation.ts,
 * task 4) consumes them. Nothing here knows about rules.
 *
 * Two independent dimensions, per SPEC:330:
 *   provenance  — WHERE the value came from (not a confidence score)
 *   availability— WHETHER the collector could decide the value at all
 */

/**
 * SPEC:306-328 — identifies the evidence source, not certainty.
 *
 * EXTERNAL was unreachable until WP4.1 (DPC-3, closed 2026-10-17: document
 * reachability only, no fake producer built for it). Since WP4.1 task 56b the
 * coverage provider (src/providers/coverage.ts) is a real EXTERNAL producer.
 *
 * DPC-4 (WP4.1, task 56a): provider identity/version/revision fields are
 * present on `EvidenceRecord` (provider?, provider_version?, source_revision?),
 * together with the REPORT_SCHEMA_VERSION bump to '0.4' (current version: '0.6',
 * ADR-035 0.4-to-0.5 lineage; ADR-049 0.5-to-0.6). They remain optional and
 * only meaningful when provenance === EXTERNAL.
 */
export enum Provenance {
  DIRECT = 'DIRECT',
  DERIVED = 'DERIVED',
  EXTERNAL = 'EXTERNAL',
}

/** SPEC:334-360 — every evidence value must distinguish known / unknown / not applicable. */
export enum Availability {
  KNOWN = 'KNOWN',
  UNKNOWN = 'UNKNOWN',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
}

/**
 * Core-owned, single source of truth for the evidence/analysis scope value ('test-body').
 * Adapters re-export this as ANALYSIS_SCOPE so adapter code uses its own name; the alias
 * must stay value-identical (seam), never diverge or be renamed independently.
 */
export const EVIDENCE_SCOPE_TEST_BODY = 'test-body';

/**
 * Closed set of evidence type ids thresholded by rules.
 *
 * `uncovered_critical` and `coverage_range` are SIBLING file-level records the
 * mutation provider emits next to `mutation_score` (Phase 4 Unit 1, backlog #2;
 * decision `sibling_evidence_records` in
 * jev/record/ctmut001-payload-2026-11-30.md). They are additive: no existing
 * record's value shape changes (wire stays additive-only; 0.5→0.6 per ADR-049).
 */
export const EVIDENCE_TYPES = [
  'assertion_count',
  'line_coverage',
  'mutation_score',
  'uncovered_critical',
  'coverage_range',
  'unestablished_assertion',
  // ADR-048 (plan D task 7): central execution-proof adjudication input. Fifth
  // member per ADR-048 (§1) — appended after `unestablished_assertion`, additive
  // at schema 0.5. Its only consumer is CT-INT-003.local_decision.
  'execution_proof',
  // ADR-050 / ADR-035 amendment 2026-12-15: gap-vocabulary signal (present-only,
  // count >= 0, no COVERAGE_RANK). Engine stays type-blind (ADR-035:41-42).
  'mock_interception_unverified',
] as const;
export type EvidenceType = (typeof EVIDENCE_TYPES)[number];

/** Neutral home for the assertion-count evidence key (EVIDENCE_TYPES[0]). */
export const EVIDENCE_ASSERTION_COUNT = 'assertion_count';

/**
 * D10 — HOW an assertion was established, along the syntax→execution axis.
 *
 * Orthogonal to both other dimensions. It is not availability (a form can be
 * fully classified and still be only observed, never executed) and it is not
 * collection status. `Availability.UNKNOWN` stays UNKNOWN: nothing here promotes
 * a value to a definite claim, and an observed form is never upgraded to
 * execution-established by inference.
 *
 * Taxonomy (three levels, in decreasing strength):
 *   EXECUTION_ESTABLISHED — a straight-line test-body assertion: execution of
 *     the test proves the assertion itself ran. In Python, a unittest TestClass
 *     method IS a straight-line test body; class-method containment is not
 *     nesting.
 *   SYNTAX_OBSERVED — the assertion FORM is visible in source, but execution
 *     does not establish it (nested helper called from the body; assertion in a
 *     conditional/loop branch). pytest `@given` properties are this level.
 *   UNSUPPORTED — the form the adapter cannot classify at all.
 *
 * Classification is language-specific and therefore lives in the adapters
 * (src/adapters/*); core only names the axis. Adapters DO populate it today:
 *   - src/adapters/typescript/collector.ts:260,289 — EvidenceStrength.UNSUPPORTED
 *     for unscanned / unsupported forms (no classified form to report).
 *   - src/adapters/typescript/collector.ts:331,420 — classifyFormStrength
 *     (weakest-finding-wins aggregation).
 *   - src/adapters/python/collector.ts:736 — testStrength (SYNTAX_OBSERVED for
 *     @given, else weakest reduction over the declaration's asserts).
 *   - src/adapters/python/collector.ts:813 — aggregateSubjectStrength
 *     (subject-level weakest reduction).
 */
export enum EvidenceStrength {
  /** Form observed in source; execution does not establish it. */
  SYNTAX_OBSERVED = 'SYNTAX_OBSERVED',
  /** Straight-line test-body assertion: execution proves the assertion ran. */
  EXECUTION_ESTABLISHED = 'EXECUTION_ESTABLISHED',
  /** The adapter cannot classify this form at all. */
  UNSUPPORTED = 'UNSUPPORTED',
}

/** SPEC:421 — what the collector examined and what it knows how to recognize. */
export enum CollectionStatus {
  COMPLETE = 'COMPLETE',
  PARTIAL = 'PARTIAL',
  UNAVAILABLE = 'UNAVAILABLE',
}

/** SPEC:414-423 — collection coverage for one evidence type. */
export interface EvidenceCoverage {
  status: CollectionStatus;
  supported_frameworks: string[];
  supported_assertion_forms: string[];
}

/** SPEC:296-301 — source location when the collector can point at it. */
export interface EvidenceLocation {
  file: string;
  line: number;
  column?: number;
  /**
   * Provenance contract §2.2 — optional 1-based range end. Present ONLY when
   * the producer reliably knows the span; both range keys travel together (a
   * half-range is invalid and is never emitted).
   */
  end_line?: number;
  end_column?: number;
}

/**
 * A4 OPTION A — per-evidence conflicts, alongside the primary value.
 * Both values and their provenance are preserved (SPEC:507 policy is applied
 * by the engine, not here). Conflicts do NOT imply incompleteness (SPEC:366).
 */
export interface EvidenceConflict {
  value: unknown;
  source: string;
  provenance: Provenance;
  collector_version: string;
}

/**
 * WP3 plan task 1 (CT-INT-006, contract §3; ADR-055) — the normalized
 * declaration-state classification vocabulary. This is the VALUE vocabulary of
 * one additive field, not an evidence type: `EVIDENCE_TYPES` stays closed
 * (ADR-035) and the report wire stays 0.6 (R9).
 */
export type DeclarationStateClassification =
  'unconditional-skip' | 'conditional-skip' | 'xfail' | 'focused' | 'pending' | 'conditional-uncertain' | 'none';

/**
 * WP3 plan task 1 (CT-INT-006, contract §3) — the state record riding on a
 * per-declaration `assertion_count` record (additive, present-only).
 *
 * `availability` is the STATE observation's availability, not the assertion
 * count's: a present state is directly observed from source syntax (provenance
 * DIRECT), so it is `KNOWN` by construction even when the parent record's count
 * availability stays `UNKNOWN` under the assertion-count executability gap
 * (gap (a); contract §6). The field never changes the parent record's own
 * `availability`/`coverage`.
 */
export interface DeclarationState {
  classification: DeclarationStateClassification;
  /** Verbatim condition source; present only for conditional forms (contract §3). */
  condition?: string;
  /** `true` only when a static evaluator decided the condition (contract §3). */
  condition_evaluable: boolean;
  /** The recognized framework form that produced the classification, e.g. `it.skip`. */
  framework_form: string;
  availability: Availability;
}

/**
 * WP3 plan task 3 (CT-DET-001, contract §2.1) — the two signal tiers. The
 * high-confidence tier (ruling R4) can support a FAIL verdict; the informational
 * tier (ruling R5) is an observation that never FAILs. Value vocabulary of one
 * additive field, not an evidence type: `EVIDENCE_TYPES` stays closed (ADR-035)
 * and the report wire stays 0.6 (R9).
 */
export type NondeterminismTier = 'high-confidence' | 'informational';

/** Contract §2/§2.1 — the closed set of recognized signal kinds. */
export type NondeterminismSignalKind =
  'unseeded_randomness' | 'wall_clock_read' | 'timing_wait' | 'environment_dependency';

/**
 * WP3 plan task 3 (CT-DET-001, contract §2) — ONE recorded source signal.
 *
 * `exemption_decidable` is `false` when the static exemption check itself could
 * not be decided (contract §2.2 uncertain-exemption row): the signal is still
 * recorded — never silently dropped — and the rule yields INDETERMINATE for it
 * (contract §3.2). `location` points at the offending expression (contract §2).
 */
export interface NondeterminismSignal {
  tier: NondeterminismTier;
  signal_kind: NondeterminismSignalKind;
  /** The specific API observed, e.g. 'Math.random'. */
  api: string;
  /** Whether a static exemption (constant seed / fake timers) applied (§2.2). */
  exempt: boolean;
  /** `false` when seed/fake-timer visibility could not be decided statically. */
  exemption_decidable: boolean;
  /** Why exempt (or, when decidable false, what could not be decided) (§2.2). */
  exemption_reason?: string;
  location?: EvidenceLocation;
}

/**
 * CT-EXC-001 — exception specificity record captured by the collector
 * (contract §3). R6 classification: omitted/base-class = broad, specific-subclass = narrow,
 * dynamic = INDETERMINATE.
 */
export interface ExceptionSpecificity {
  /** The assertion form: toThrow, rejects.toThrow, pytest.raises, assertRaises. */
  form: 'toThrow' | 'rejects.toThrow' | 'pytest.raises' | 'assertRaises';
  /** R6 classification: omitted (no arg), base-class (Error/Exception), specific-subclass, or dynamic (variable). */
  expected: 'omitted' | 'base-class' | 'specific-subclass' | 'dynamic';
  /** The literal type name when statically known, e.g. 'TypeError'. */
  expected_type?: string;
  /** True when expected resolves to Error/Exception/BaseException (or framework default). */
  is_base_class: boolean;
  /** True when the expectation is a literal class reference. */
  literal: boolean;
  /** Per-assertion location (R11) — the call site, not the declaration. */
  location?: EvidenceLocation;
}

/**
 * One normalized evidence item. Field names follow the report JSON shape
 * (SPEC:247-269) so serialization stays a rename-free copy.
 */
export interface EvidenceRecord {
  /** Evidence type id, e.g. 'assertion_count'. */
  type: string;
  value: unknown;
  availability: Availability;
  provenance: Provenance;
  /** Collector id, e.g. 'typescript-jest-adapter'. */
  source: string;
  /** Constant string — no timestamps (plan guardrail). */
  collector_version: string;
  /**
   * The ANALYSIS scope the collector scanned, e.g. 'test-body'
   * (`ANALYSIS_SCOPE`, src/adapters/typescript/support.ts:16).
   *
   * This is NOT the record's subject. It says which construct the collector
   * looked at; it never says WHICH test or file the value belongs to. Every
   * shipped producer fills the same constant, at file level
   * (collector.ts:339) and per declaration (collector.ts:411) alike, so the
   * string alone cannot distinguish the two.
   *
   * Subject attribution is STRUCTURAL, and deliberately not a field here:
   *   - a file-level aggregate record sits in `AnalysisOutput.evidence`
   *     (analysis.ts:109) and is the aggregate over the whole file;
   *   - a per-declaration record sits in that declaration's own
   *     `TestScopeResult.evidence` (analysis.ts:100, built at
   *     collector.ts:379-445) and covers that one declaration.
   *
   * The engine reads exactly one such map per scope
   * (src/core/evaluation.ts:152-162) and looks up one type inside it
   * (:96-98), so a sibling declaration's evidence has no path to a verdict.
   * A `test_id`/`subject` field would have no reader that does not already
   * have this context, and adding one would reach the JSON report
   * (src/reporters/json.ts:63-99) and require a REPORT_SCHEMA_VERSION bump.
   */
  scope: string;
  coverage: EvidenceCoverage;
  /** Required whenever the value is unknown, partial or unavailable. */
  reason?: string;
  location?: EvidenceLocation;
  conflicts?: EvidenceConflict[];
  /**
   * Phase 3 (Unit A) — per-declaration unestablished-assertion evidence.
   * Additive, optional: absent (undefined) when there are no unestablished
   * recognized assertions in the declaration; never serialized as `{count:0,
   * reasons:[]}`. Provenance DIRECT, scope `test-body`. Only meaningful on
   * per-declaration records; file-level aggregate records leave it unset.
   */
  unestablished_assertions?: { count: number; reasons: string[] };
  /**
   * Phase 3 (Unit A) — per-declaration unclassified-construct evidence.
   * Additive, optional: absent (undefined) when there are no unclassified
   * constructs in the declaration; never serialized as `{count:0, reasons:[]}`.
   * Provenance DIRECT, scope `test-body`. Only meaningful on per-declaration
   * records; file-level aggregate records leave it unset.
   */
  unclassified_constructs?: { count: number; reasons: string[] };
  /**
   * WP3 plan task 1 (CT-INT-006, contract §3) — per-declaration execution-state
   * classification. Additive, present-only: absent unless the adapter classified
   * a recognized state modifier (`it.skip` → `unconditional-skip`); never
   * synthesized as `{classification:'none'}` on ordinary records (contract §3).
   * Only meaningful on per-declaration records; file-level aggregate records
   * leave it unset (the `allScanned` gate is unchanged).
   */
  declaration_state?: DeclarationState;
  /**
   * WP3 plan task 3 (CT-DET-001, contract §2) — per-declaration nondeterminism
   * source signals. Additive, present-only: absent unless the adapter observed
   * at least one signal; never synthesized as `[]` on ordinary records. Only
   * meaningful on per-declaration records; file-level aggregate records leave it
   * unset. Zero or more signals, each with its own source location (§2.1);
   * wire stays 0.6 (R9).
   */
  nondeterminism_signal?: NondeterminismSignal[];
  /**
   * CT-EXC-001 — broad exception assertion evidence (contract §4.3).
   * Additive, present-only: absent unless the adapter captured an exception
   * expectation on an exception-accepting assertion (`toThrow`, `rejects.toThrow`,
   * `pytest.raises`, `assertRaises`). Never synthesized on ordinary records.
   * Each entry records the form, expected classification, and location.
   * Wire stays 0.6 (R9).
   */
  exception_specificity?: ExceptionSpecificity[];
  /**
   * ADR-050 — mock-interception-unverified evidence (gap-vocabulary signal, present-only).
   * Additive, optional: absent (undefined) when no assertions depend on mocks whose
   * interception effectiveness cannot be verified statically; never serialized as
   * `{count:0, reasons:[]}`. Provenance DIRECT, scope `test-body`.
   */
  mock_interception_unverified?: { count: number; reasons: string[] };
  /**
   * DPC-4 (WP4.1) — provider identity for EXTERNAL provenance records.
   * Only meaningful when `provenance === Provenance.EXTERNAL`; DIRECT and
   * DERIVED records never carry these. Undefined for non-EXTERNAL records and
   * absent from the serialized JSON when unset (rename-free copy).
   */
  provider?: string;
  /** Provider/tool version string. Only meaningful with EXTERNAL provenance. */
  provider_version?: string;
  /** Source revision the external evidence was derived from. Only meaningful with EXTERNAL provenance. */
  source_revision?: string;
  /**
   * CT-COV-001 — the coverage evidence came from a run SCOPED TO ONE TEST FILE
   * (`vitest run <file> --coverage`, design §1 "Marker mechanism").
   *
   * Additive, optional: absent (undefined) unless the caller opted in
   * (`--per-test-run` / `per_test_run` on `CoverageReportOptions`), so unmarked
   * input keeps ADR-031 semantics byte-identical. It describes the RUN SCOPE of
   * the parsed report, never a per-declaration attribution: the claim stays
   * "the mapped production file was exercised in the run of this test file".
   *
   * Only the coverage provider (src/providers/coverage.ts) sets it; DIRECT
   * records never carry it.
   */
  per_test_run?: boolean;
  /**
   * D-20261117-2 — record carries a property-based (hypothesis @given) count.
   * Additive, optional, present-only: absent (undefined) unless the producer
   * detected @given; detection-affirmative only, never negative evidence.
   * Count is not case-exhaustive. Only assertion_count records set it.
   */
  property_based?: boolean;
  /**
   * D10 — how this assertion was established (see `EvidenceStrength`).
   *
   * Additive, optional: absent (undefined) means the producing adapter does not
   * classify strength for that record (some records still carry none — gapped
   * declarations with no classified form, property-based @given counts). Both
   * adapters classify strength today on the records they produce, so this field
   * is no longer universally absent. It never substitutes for `availability`;
   * the two are independent axes and a strength never turns UNKNOWN into KNOWN.
   */
  evidenceStrength?: EvidenceStrength;
  /**
   * ADR-048 (plan D task 7) — per-declaration execution-proof adjudication
   * input. Additive, optional, present-only: absent (undefined) unless a
   * run-derived proof with the ADR-045 Tier-1 preconditions (per-test-run
   * attestation, self-coverage mapping, single declaration, revision match) was
   * derived for the declaration. A KNOWN proof carries a finite covered-line
   * count in `value` and the line numbers it reaches in `covered_assertion_lines`;
   * an UNKNOWN/NOT_APPLICABLE proof carries NO numeric value (ADR-048 §4,
   * UNKNOWN⇒no-value invariant) and cannot establish anything. Consumed only by
   * CT-INT-003.local_decision; the engine stays type-blind (ADR-035:42).
   */
  covered_assertion_lines?: number[];
  /**
   * ADR-048 (§3) — source tier the proof was derived at (`'tier1'` is the
   * numeric, attested tier; `'tier2'`/`'tier3'` are the UNKNOWN availability
   * tiers). Present-only; meaningful only on an `execution_proof` record.
   */
  source_tier?: string;
}

/**
 * Params for `makeEvidenceRecord`. Required fields mirror `EvidenceRecord`'s
 * required shape (type, value, availability, provenance, source, coverage).
 * `collector_version` and `scope` are optional with safe defaults (see factory).
 *
 * Discriminated on `provenance`: provider/provider_version/source_revision are
 * only legal when provenance === EXTERNAL. Passing them for DIRECT/DERIVED is a
 * compile error (excess-property check on the union member).
 */
export type MakeEvidenceBaseParams = {
  type: string;
  value: unknown;
  availability: Availability;
  source: string;
  coverage: EvidenceCoverage;
  collector_version?: string;
  scope?: string;
  reason?: string;
  location?: EvidenceLocation;
  conflicts?: EvidenceConflict[];
  unestablished_assertions?: { count: number; reasons: string[] };
  unclassified_constructs?: { count: number; reasons: string[] };
  mock_interception_unverified?: { count: number; reasons: string[] };
  evidenceStrength?: EvidenceStrength;
  property_based?: boolean;
  covered_assertion_lines?: number[];
  source_tier?: string;
};

export type MakeEvidenceDirectParams = MakeEvidenceBaseParams & {
  provenance: Provenance.DIRECT | Provenance.DERIVED;
};

export type MakeEvidenceExternalParams = MakeEvidenceBaseParams & {
  provenance: Provenance.EXTERNAL;
  provider?: string;
  provider_version?: string;
  source_revision?: string;
};

export type MakeEvidenceParams = MakeEvidenceDirectParams | MakeEvidenceExternalParams;

/**
 * Single construction seam for `EvidenceRecord`. Hides the 16-field shape,
 * defaults `scope` to `EVIDENCE_SCOPE_TEST_BODY` and `collector_version` to ''
 * (empty — never a plausible version, so a caller that forgets to pass its
 * own version cannot masquerade as a real collector/provider; providers and the
 * adapter always pass their own). Provider identity fields are attached ONLY
 * when `provenance === EXTERNAL` and only when supplied, so DIRECT/DERIVED
 * records omit them entirely (no `provider: undefined` keys).
 */
export function makeEvidenceRecord(params: MakeEvidenceParams): EvidenceRecord {
  const record: EvidenceRecord = {
    type: params.type,
    value: params.value,
    availability: params.availability,
    provenance: params.provenance,
    source: params.source,
    collector_version: params.collector_version ?? '',
    scope: params.scope ?? EVIDENCE_SCOPE_TEST_BODY,
    coverage: params.coverage,
  };
  if (params.reason !== undefined) {
    record.reason = params.reason;
  }
  if (params.location !== undefined) {
    record.location = params.location;
  }
  if (params.conflicts !== undefined) {
    record.conflicts = params.conflicts;
  }
  if (params.unestablished_assertions !== undefined) {
    record.unestablished_assertions = params.unestablished_assertions;
  }
  if (params.unclassified_constructs !== undefined) {
    record.unclassified_constructs = params.unclassified_constructs;
  }
  if (params.mock_interception_unverified !== undefined) {
    record.mock_interception_unverified = params.mock_interception_unverified;
  }
  if (params.evidenceStrength !== undefined) {
    record.evidenceStrength = params.evidenceStrength;
  }
  if (params.property_based !== undefined) {
    record.property_based = params.property_based;
  }
  if (params.covered_assertion_lines !== undefined) {
    record.covered_assertion_lines = params.covered_assertion_lines;
  }
  if (params.source_tier !== undefined) {
    record.source_tier = params.source_tier;
  }
  if (params.provenance === Provenance.EXTERNAL) {
    const external = params as MakeEvidenceExternalParams;
    if (external.provider !== undefined) {
      record.provider = external.provider;
    }
    if (external.provider_version !== undefined) {
      record.provider_version = external.provider_version;
    }
    if (external.source_revision !== undefined) {
      record.source_revision = external.source_revision;
    }
  }
  return record;
}

/**
 * M1 — availability is governed by the COLLECTOR'S EXECUTABILITY, not by
 * coverage.status alone.
 *
 * `coverage.status === COMPLETE` means "the scan ran to completion", NOT "every
 * value is known". A completed scan of an unsupported construct (assertion in a
 * callback, computed matcher) still yields UNKNOWN for that evidence item — so
 * the collector reports PARTIAL there rather than claiming COMPLETE.
 *
 * NOT_APPLICABLE is never inferred from collection status. It is only returned
 * when the caller supplies an explicit justification that the evidence type is
 * irrelevant to the declared scope (SPEC:380; plan A8).
 *
 * @param status collector executability for THIS evidence item
 * @param irrelevantToScopeReason justification; when present, NOT_APPLICABLE
 */
export function deriveAvailability(status: CollectionStatus, irrelevantToScopeReason?: string): Availability {
  if (status === CollectionStatus.COMPLETE) {
    return Availability.KNOWN;
  }
  if (irrelevantToScopeReason !== undefined) {
    return Availability.NOT_APPLICABLE;
  }
  return Availability.UNKNOWN;
}
