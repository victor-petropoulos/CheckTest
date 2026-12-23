/**
 * TypeScript/Jest adapter — deterministic AST collector (plan task 3).
 *
 * `ts.createSourceFile` -> parse diagnostics -> framework detection -> walk the
 * test bodies of the file for `expect()` chains. Produces normalized
 * `AnalysisOutput` built ONLY from `src/core` types; no AST node escapes this
 * module (KickOff:134).
 *
 * Guardrails honoured here:
 *   - adapter -> core only; `src/core` and `src/rules` never import `typescript`
 *   - deterministic: no clock, no randomness, no I/O beyond reading the file
 *   - the test file is never executed at runtime (out of scope, KickOff:194)
 *
 * Executability (A7): an assertion is `established` only when it sits in the
 * straight-line body of a test. It is `unestablished` after an unconditional
 * return/throw, inside a nested block or callback, or inside a declaration form
 * we do not fully support — mere presence does not prove execution
 * (KickOff:108-109). The precise definition is STRAIGHT_LINE below (E).
 *
 * Declarations (F): every `it`/`test` call site is located, including the forms
 * the collector does not fully support (`each`, `skip`, `only`, `todo`, ...).
 * Each one is reported with a reason; none is silently omitted.
 *
 * Framework detection stays FILE-scoped (plan task 7, hardening c): imports are
 * module-scoped, so a mixed file has no per-test framework. Such a file is
 * UNSUPPORTED and emits NO per-test records at all — a per-test PASS on a file
 * whose framework was never established would be exactly the over-claim the
 * whole design avoids.
 */

import { readFileSync } from 'fs';
import { basename } from 'path';

import ts from 'typescript';

import {
  AnalysisOutput,
  AnalysisStatus,
  AnalysisSubject,
  AnalysisSummary,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestScopeResult,
  TestType,
} from '../../core/analysis';
import {
  Availability,
  CollectionStatus,
  EvidenceLocation,
  EvidenceRecord,
  EvidenceStrength,
  ExceptionSpecificity,
  NondeterminismSignal,
  NondeterminismSignalKind,
  NondeterminismTier,
  Provenance,
  deriveAvailability,
  makeEvidenceRecord,
} from '../../core/evidence';
import {
  ANALYZER_ID,
  ANALYSIS_SCOPE,
  COLLECTOR_VERSION,
  CUSTOM_HELPER_NAME_PATTERNS,
  EVIDENCE_ASSERTION_COUNT,
  EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
  EVIDENCE_UNESTABLISHED_ASSERTION,
  SUPPORTED_ASSERTION_FORMS,
  SUPPORTED_FRAMEWORKS,
  MOCHA_FRAMEWORK,
  TestDeclaration,
  DeclarationGap,
  DeclarationSite,
  classifyDeclarationState,
  classifyForm,
  classifyTestDeclaration,
  collectTestAliases,
  collectTestShadows,
  declarationGapReason,
  declarationLabel,
  declarationName,
  declarationSite,
  detectFrameworkDetail,
  isCapabilityGap,
  isExpectChain,
  looksLikeCustomHelper,
  rootIdentifier,
  shortText,
  UNKNOWN_FRAMEWORK,
  UNSUPPORTED_ASSERTION_NAMESPACES,
} from './support';
import { classifyFormStrength } from './regex-assertion-count';

/** `parseDiagnostics` is internal to the compiler but stable across TS 5/6 releases. */
interface SourceFileWithParseDiagnostics extends ts.SourceFile {
  parseDiagnostics: readonly ts.Diagnostic[];
}

const REASON_AFTER_HALT =
  'assertion appears after an unconditional return/throw; execution cannot be established statically';
const REASON_CALLBACK = 'assertion is inside a callback; callback execution cannot be established statically';
const REASON_NESTED_BLOCK =
  'assertion is inside a nested block (if/loop/try/switch); straight-line execution cannot be established statically';
/**
 * Plan D (task 5) — D1 loop-candidate supply. A loop-nested assertion whose
 * loop has a statically non-empty iterable (or a literal bound) and an in-loop
 * recognized expect is NOT established here — only SUPPLIED as a candidate for
 * the central execution-proof layer (task 7, ADR-048). Q1 hybrid hard ordering:
 * the D1 recognizer never sets `established` or a verdict on its own.
 */
const REASON_LOOP_CANDIDATE =
  'assertion is inside a loop with a statically non-empty iterable; execution cannot be established without run proof (candidate supplied for execution-proof adjudication)';

/**
 * P1.3 — reported when the framework was DERIVED from bare-global identifiers
 * rather than a runtime import (support.ts `detectFrameworkDetail`). Names the
 * inferred signal and the ambiguity it cannot resolve, so the derivation is
 * never read as proof (docs/limitations.md §4).
 */
const FRAMEWORK_DERIVED_REASON =
  "framework 'jest' derived from bare-global test declarations and expect() usage with no framework import; " +
  'bare globals cannot distinguish jest from mocha/chai/jasmine, so assertions are counted only when the matcher matches a supported form';

const MOCHA_DERIVED_REASON =
  "framework 'mocha' derived from bare-global test declarations without any bare expect() call (derived from bare-global); " +
  'bare globals cannot distinguish jest from mocha/chai/jasmine, so assertions are counted only when the matcher matches a supported form';

/** One assertion-like construct found in a test body. */
interface AssertionFinding {
  /** Supported form ID, or null when the construct could not be classified. */
  form: string | null;
  /** True only for a recognized form in a straight-line test body. */
  established: boolean;
  /** Why the value is unknown/partial. Empty when fully established. */
  reason: string;
  /** Short source rendering, used in reasons. */
  syntax: string;
  line: number;
  /**
   * Plan D (task 5) — D1 loop-candidate supply. Set only on a recognized
   * assertion whose enclosing loop has a static non-empty proof AND an in-loop
   * recognized expect. Never flips `established`: candidate-only per Q1; the
   * central execution-proof layer (task 7) adjudicates.
   */
  proofCandidate?: LoopProofCandidate;
  /**
   * ADR-050 — true when the assertion's truth depends on mock/spy interception
   * (binding roots at a collected mock construction, or mock-interaction matcher).
   * Diagnostic context only; does NOT change `established` (assertion executes).
   */
  mockDependent?: boolean;
  /**
   * CT-EXC-001 — exception specificity for toThrow/rejects.toThrow assertions.
   * Present-only: only set when the form is an exception-accepting assertion.
   */
  exceptionSpecificity?: ExceptionSpecificity;
}

/** One D1 loop-candidate proof (task 5). */
interface LoopProofCandidate {
  /** Loop form: `for-of` | `for-in` | `for` | `while`. */
  loopForm: string;
  /** Static non-empty proof, e.g. `non-empty array literal (3 elements)`. */
  proof: string;
  /**
   * Plan D.1 (K1/K2/K3) — DIRECT-tier static size proof fields. Present only
   * when the loop iterates an identifier/member expression proven non-empty by
   * a strict size assertion (K3 forms) placed straight-line before the loop in
   * the same block with no intervening write/alias/mutating call on the binding
   * (K2). Absent for the literal-bound proof path above.
   */
  bindingKey?: string;
  sizeLiteral?: string;
  nonZero?: boolean;
  sizeLine?: number;
  /** Lines of the recognized in-loop expect(s), filled after the loop body scan. */
  expectLines?: number[];
}

/** Findings owned by EXACTLY one declaration site (plan task 1 — never summed across declarations). */
interface DeclarationFindings {
  site: DeclarationSite;
  findings: AssertionFinding[];
  /** 0-based index of this declaration among the declarations sharing its line. */
  index: number;
  /**
   * WP3 plan task 3 (CT-DET-001, contract §2) — nondeterminism signals observed
   * in THIS declaration's body. Present-only: omitted when none were observed.
   */
  signals?: NondeterminismSignal[];
}

/** Phase 6 decision B — .js/.jsx files whose source carries a likely JSX tag
 * parse under ScriptKind.JSX; everything else keeps ScriptKind.TS. Heuristic:
 * a tag-shaped `<Tag ...>` / `<Tag/>` token anywhere in the source (no
 * preceding-context gating). False positives fall back: if ScriptKind.JSX yields
 * parse diagnostics, retry ScriptKind.TS and report whichever parses. */
const JSX_TAG_HINT = /<[A-Za-z][A-Za-z0-9]*(\s|\/?>)/;

function parseSourceFile(filePath: string, sourceText: string): ts.SourceFile {
  const looksJs = /\.(jsx?|tsx?)$/.test(filePath) && JSX_TAG_HINT.test(sourceText);
  const kind = looksJs ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true, kind);
  if (kind === ts.ScriptKind.JSX && ((sf as SourceFileWithParseDiagnostics).parseDiagnostics ?? []).length > 0) {
    const fallback = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
    if (((fallback as SourceFileWithParseDiagnostics).parseDiagnostics ?? []).length === 0) return fallback;
  }
  return sf;
}

/**
 * Collect normalized evidence for one test file.
 *
 * @param filePath path to the test file to analyze
 * @param declaredType caller-declared test type; never inferred (A3, SPEC:450-458)
 * @param frameworkOverride §10 declared per-file framework (P2-12): when set,
 *   this DECLARED identity supplies the framework ahead of detection — no
 *   heuristic, no runtime execution, off by default. An override value outside
 *   SUPPORTED_FRAMEWORKS fails closed through the existing `unsupported()`
 *   path below, never a guess.
 */
export function collectAnalysis(
  filePath: string,
  declaredType: TestType = TestType.UNKNOWN,
  frameworkOverride?: string,
): AnalysisOutput {
  let sourceText: string;
  try {
    sourceText = readFileSync(filePath, 'utf8');
  } catch (error) {
    return failed(filePath, declaredType, undefined, `unable to read test file: ${(error as Error).message}`);
  }

  const sourceFile = parseSourceFile(filePath, sourceText);

  const parseDiagnostics = (sourceFile as SourceFileWithParseDiagnostics).parseDiagnostics ?? [];
  if (parseDiagnostics.length > 0) {
    return failed(filePath, declaredType, undefined, formatParseDiagnostics(sourceFile, parseDiagnostics));
  }

  const detection = detectFrameworkDetail(sourceFile);
  // §10 declared override beats detection (unknown/jest/mixed alike); with no
  // override this is byte-identical to detection-only behavior.
  const framework = frameworkOverride ?? detection.framework;
  if (!SUPPORTED_FRAMEWORKS.includes(framework)) {
    return unsupported(filePath, declaredType, framework);
  }

  const perDeclaration = collectTestBodyFindings(
    sourceFile,
    collectTestAliases(sourceFile),
    collectTestShadows(sourceFile),
  );
  // A DECLARED framework is not derived: the derived-framework note and the
  // PARTIAL framework_detection capability only apply to detection output.
  return supported(
    filePath,
    declaredType,
    framework,
    perDeclaration,
    frameworkOverride === undefined && detection.derived,
  );
}

/* ------------------------------------------------------------------ *
 * Outputs
 * ------------------------------------------------------------------ */

function subject(filePath: string, declaredType: TestType, framework?: string): AnalysisSubject {
  return {
    id: filePath,
    name: basename(filePath),
    file: filePath,
    language: 'typescript',
    ...(framework === undefined ? {} : { framework }),
    type: declaredType,
  };
}

function summary(status: AnalysisStatus, completeness: Completeness, declaredType: TestType): AnalysisSummary {
  return {
    status,
    completeness,
    scope: ANALYSIS_SCOPE,
    test_type: {
      value: declaredType,
      // A3 — the type is declared by the caller or defaults; never inferred.
      source: declaredType === TestType.UNKNOWN ? ClassificationSource.DEFAULT : ClassificationSource.EXPLICIT,
    },
  };
}

/** Named capabilities reported alongside the evidence (SPEC:395-399). */
function capabilitiesOf(status: CollectionStatus): Record<string, CapabilityStatus> {
  return {
    assertion_forms:
      status === CollectionStatus.COMPLETE
        ? CapabilityStatus.AVAILABLE
        : status === CollectionStatus.PARTIAL
          ? CapabilityStatus.PARTIAL
          : CapabilityStatus.UNAVAILABLE,
    // A1 — no cross-file helper resolution in milestone-1.
    custom_helper_resolution: CapabilityStatus.UNAVAILABLE,
    // KickOff:194 — the test file is never executed.
    runtime_execution: CapabilityStatus.UNAVAILABLE,
  };
}

function coverage(status: CollectionStatus) {
  return {
    status,
    supported_frameworks: [...SUPPORTED_FRAMEWORKS],
    supported_assertion_forms: [...SUPPORTED_ASSERTION_FORMS],
  };
}

/** Parse diagnostics preserved in the report (plan §8 — never stderr-only). */
function formatParseDiagnostics(sourceFile: ts.SourceFile, diagnostics: readonly ts.Diagnostic[]): string {
  const shown = diagnostics.slice(0, 5).map((diagnostic) => {
    const position = diagnostic.start ?? 0;
    const { line } = sourceFile.getLineAndCharacterOfPosition(position);
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ');
    return `TS${diagnostic.code} ${message} (line ${line + 1})`;
  });
  const suffix = diagnostics.length > shown.length ? `, +${diagnostics.length - shown.length} more` : '';
  return `parse diagnostics (${diagnostics.length}): ${shown.join('; ')}${suffix}`;
}

function failed(
  filePath: string,
  declaredType: TestType,
  framework: string | undefined,
  reason: string,
): AnalysisOutput {
  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    value: undefined,
    // No value was established — never report a fabricated zero (KickOff:72).
    availability: deriveAvailability(CollectionStatus.UNAVAILABLE),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverage(CollectionStatus.UNAVAILABLE),
    reason,
    // D10 — a file we never scanned produced no classified form at all.
    evidenceStrength: EvidenceStrength.UNSUPPORTED,
  });
  return {
    subject: subject(filePath, declaredType, framework),
    // A failed scan is never COMPLETE (SPEC:425).
    analysis: summary(AnalysisStatus.FAILED, Completeness.INCOMPLETE, declaredType),
    evidence: { [EVIDENCE_ASSERTION_COUNT]: record },
    capabilities: capabilitiesOf(CollectionStatus.UNAVAILABLE),
  };
}

/**
 * P1-42 — machine-parseable owner-action marker appended to the
 * framework-unknown UNSUPPORTED reason (docs/limitations.md §42). Grammar:
 * `; owner_action=<snake_case token>` at the end of the reason text. The hint
 * starts after the verbatim supported-framework list so substring checks that
 * stop before the bracket stay green. Mixed-framework files keep the bare
 * reason: §42's owner action is framework-unknown specific.
 */
const OWNER_ACTION_DECLARE_FRAMEWORK = '; owner_action=declare_supported_framework';

function unsupported(filePath: string, declaredType: TestType, framework: string): AnalysisOutput {
  const reason =
    `framework '${framework}' is outside the supported framework list [${SUPPORTED_FRAMEWORKS.join(', ')}]` +
    (framework === UNKNOWN_FRAMEWORK ? OWNER_ACTION_DECLARE_FRAMEWORK : '');
  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    value: undefined,
    // An unsupported framework is a CAPABILITY GAP, not an irrelevant evidence
    // type: assertion_count still applies to a vitest test, we simply cannot
    // collect it. A8's primary mapping applies — UNAVAILABLE -> UNKNOWN — so the
    // engine's unknown_evidence_policy can fire (KickOff:72: never let a gap
    // read as an absent value).
    availability: deriveAvailability(CollectionStatus.UNAVAILABLE),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverage(CollectionStatus.UNAVAILABLE),
    reason,
    // D10 — an unsupported framework is never parsed, so no form is classified.
    evidenceStrength: EvidenceStrength.UNSUPPORTED,
  });
  return {
    subject: subject(filePath, declaredType, framework),
    analysis: summary(AnalysisStatus.UNSUPPORTED, Completeness.NOT_APPLICABLE, declaredType),
    evidence: { [EVIDENCE_ASSERTION_COUNT]: record },
    capabilities: capabilitiesOf(CollectionStatus.UNAVAILABLE),
  };
}

function supported(
  filePath: string,
  declaredType: TestType,
  framework: string,
  perDeclaration: DeclarationFindings[],
  frameworkDerived = false,
): AnalysisOutput {
  const declarations = perDeclaration.map((entry) => entry.site);
  const findings = perDeclaration.flatMap((entry) => entry.findings);
  const recognized = findings.filter((finding) => finding.form !== null);
  const unclassified = findings.filter((finding) => finding.form === null);
  const established = recognized.filter((finding) => finding.established);
  // T9 — xN aggregation: established assertions in a literal-table `it.each`
  // execute rowCount times (see the per-declaration value below).
  const establishedCount = perDeclaration.reduce(
    (total, entry) =>
      total +
      entry.findings.filter((finding) => finding.form !== null && finding.established).length * entry.site.rowCount,
    0,
  );
  const gaps = declarations.filter((site) => isCapabilityGap(site.gap));

  // COMPLETE means "the collector could classify every construct AND establish
  // executability for each one" — an empty test body is COMPLETE with value 0.
  const nonePresent = findings.length === 0 && gaps.length === 0;
  const allEstablished = unclassified.length === 0 && gaps.length === 0 && established.length === recognized.length;
  const coverageStatus = nonePresent || allEstablished ? CollectionStatus.COMPLETE : CollectionStatus.PARTIAL;

  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    // Only ESTABLISHED assertions are counted (A7), each multiplied by how often
    // its declaration runs (T9: a literal `each` table's row count). The
    // availability + reason below carry the truth about what was not establishable.
    value: establishedCount,
    availability: deriveAvailability(coverageStatus),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverage(coverageStatus),
    // D10 — weakest strength among this file's findings; never promotes availability.
    evidenceStrength: classifyFormStrength(findings),
  });

  // Recognition completeness, reported separately from coverage status (SPEC:366).
  // An unclassifiable assertion is a recognition gap; so is a declaration form
  // whose body we cannot cover, because the construct itself was not understood.
  const completeness = unclassified.length > 0 || gaps.length > 0 ? Completeness.INCOMPLETE : Completeness.COMPLETE;

  // The derived-framework note leads, so the inference is stated before any
  // coverage detail (P1.3).
  const reasonParts: string[] = [];
  if (frameworkDerived) {
    if (framework === MOCHA_FRAMEWORK) {
      reasonParts.push(MOCHA_DERIVED_REASON);
    } else {
      reasonParts.push(FRAMEWORK_DERIVED_REASON);
    }
  }
  const coverageNote = coverageReason(unclassified, recognized, nonePresent, declarations);
  if (coverageNote !== undefined) {
    reasonParts.push(coverageNote);
  }
  if (reasonParts.length > 0) {
    record.reason = reasonParts.join(' | ');
  }
  const first = findings[0];
  if (first !== undefined) {
    record.location = { file: filePath, line: first.line };
  }

  // C1 (option (a)): file-level `unestablished_assertion` aggregate signal.
  // Counted ONLY over the POSITIVELY-KNOWN subset of declarations — those whose
  // body was actually scanned (site.gap === 'none') and which recognized at
  // least one assertion. Gap declarations (the five §11 forms:
  // declaration-only / unresolved-body / unsupported-form / conditional /
  // aliased) are EXCLUDED from the count — never synthesized as 0 — so a file
  // whose only declarations are gap forms yields NO signal record and the
  // subject scope stays INDETERMINATE (F1 guard: no UNKNOWN laundering).
  // Availability is KNOWN by construction (presence-and-count fact), matching
  // the per-declaration seam (ADR-035 amendment 2026-11-18).
  // Stricter F1 guard: emit the subject-scope signal ONLY when EVERY declaration
  // site is statically scanned (no gap form). A single gap declaration makes the
  // subject scope INDETERMINATE rather than aggregating over a partial subset,
  // so the five §11 gap forms can never be laundered into a KNOWN -> FAIL.
  const allScanned = perDeclaration.length > 0 && perDeclaration.every((entry) => entry.site.gap === 'none');
  const scannedRecognized = perDeclaration
    .filter((entry) => entry.site.gap === 'none')
    .filter((entry) => entry.findings.some((finding) => finding.form !== null));
  const fileEvidence: Record<string, EvidenceRecord> = { [EVIDENCE_ASSERTION_COUNT]: record };
  if (allScanned && scannedRecognized.length > 0) {
    const scannedFindings = perDeclaration
      .filter((entry) => entry.site.gap === 'none')
      .flatMap((entry) => entry.findings);
    const scannedRecognizedFindings = scannedFindings.filter((finding) => finding.form !== null);
    const scannedUnestablished = scannedRecognizedFindings.filter((finding) => !finding.established);
    const scannedUnestablishedCount = scannedUnestablished.length;
    const scannedUnestablishedReasons = [...new Set(scannedUnestablished.map((finding) => finding.reason))];
    fileEvidence[EVIDENCE_UNESTABLISHED_ASSERTION] = makeEvidenceRecord({
      type: EVIDENCE_UNESTABLISHED_ASSERTION,
      value: scannedUnestablishedCount,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverage(coverageStatus),
      unestablished_assertions: { count: scannedUnestablishedCount, reasons: scannedUnestablishedReasons },
      evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
    });
    // ADR-050 — subject-level mock_interception_unverified: emitted only when count > 0 (present-only).
    // Count = mock-dependent recognized assertions; diagnostic reasons from per-declaration findings.
    const subjectMockDependentCount = scannedRecognizedFindings.filter((f) => f.mockDependent === true).length;
    if (subjectMockDependentCount > 0) {
      const reasons = scannedRecognizedFindings
        .filter((f) => f.mockDependent === true)
        .map((f) => `${f.syntax} — ${f.reason}`);
      fileEvidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
        type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
        value: subjectMockDependentCount,
        availability: Availability.KNOWN,
        provenance: Provenance.DIRECT,
        source: ANALYZER_ID,
        collector_version: COLLECTOR_VERSION,
        scope: ANALYSIS_SCOPE,
        coverage: coverage(coverageStatus),
        evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
        mock_interception_unverified: { count: subjectMockDependentCount, reasons },
      };
    }
  }

  return {
    subject: subject(filePath, declaredType, framework),
    analysis: summary(AnalysisStatus.SUCCESS, completeness, declaredType),
    evidence: fileEvidence,
    capabilities: {
      ...capabilitiesOf(coverageStatus),
      // P1.3 — a DERIVED framework is a partial capability: the framework was
      // inferred from bare globals, not observed from a runtime import.
      ...(frameworkDerived ? { framework_detection: CapabilityStatus.PARTIAL } : {}),
    },
    // Per-declaration records appended LAST (plan task 1): the file-level
    // record above stays the AGGREGATE with its unchanged shape, and every
    // consumer reading only the old keys sees byte-identical output.
    tests: perDeclaration.map((entry) => testScopeResult(filePath, declaredType, entry)),
  };
}

/**
 * Plan task 1 — one `TestScopeResult` per declaration site.
 *
 * Each site gets its OWN summary, evidence and gap: an assertion found in one
 * body is never attributed to a sibling, and a gap on one record never changes
 * another's basis. A declaration gap reports NO value with availability
 * UNKNOWN and the gap reason, so it can never be read as a zero-assertion
 * FAIL (KickOff:72 — never let a gap read as an absent value).
 */
function testScopeResult(filePath: string, declaredType: TestType, entry: DeclarationFindings): TestScopeResult {
  const { site, findings, index } = entry;
  const recognized = findings.filter((finding) => finding.form !== null);
  const unclassified = findings.filter((finding) => finding.form === null);
  const established = recognized.filter((finding) => finding.established);
  const gapped = site.gap !== 'none';

  // shortcut: same coverage rule as the file-level record, scoped to ONE
  // declaration; a gap forces PARTIAL/UNAVAILABLE instead of a scan verdict.
  const nonePresent = findings.length === 0;
  const allEstablished = unclassified.length === 0 && established.length === recognized.length;
  const coverageStatus = gapped
    ? isCapabilityGap(site.gap)
      ? CollectionStatus.PARTIAL
      : CollectionStatus.UNAVAILABLE
    : nonePresent || allEstablished
      ? CollectionStatus.COMPLETE
      : CollectionStatus.PARTIAL;

  const record = makeEvidenceRecord({
    type: EVIDENCE_ASSERTION_COUNT,
    // Gap declarations report NO value: a fabricated 0 would be exactly the
    // zero-assertion verdict basis for a body we never scanned.
    value: gapped ? undefined : established.length * site.rowCount,
    availability: deriveAvailability(coverageStatus),
    provenance: Provenance.DIRECT,
    source: ANALYZER_ID,
    collector_version: COLLECTOR_VERSION,
    scope: ANALYSIS_SCOPE,
    coverage: coverage(coverageStatus),
    // D10 — same weakest-finding rule, scoped to ONE declaration. A gapped
    // declaration that produced no finding (e.g. `it.todo`) has no classified
    // form to report, so it never claims a strength it did not observe.
    evidenceStrength: gapped && findings.length === 0 ? EvidenceStrength.UNSUPPORTED : classifyFormStrength(findings),
  });

  // Phase 3 (Unit A) — additive per-declaration evidence, sourced from data
  // the collector already produces. Absent (undefined) when there are none, so
  // consumers reading older records see unchanged bytes; never `{count:0,...}`.
  const unestablishedFindings = recognized.filter((finding) => !finding.established);
  const unestablishedCount = unestablishedFindings.length;
  const unestablishedReasons = [...new Set(unestablishedFindings.map((finding) => finding.reason))];
  if (unestablishedCount > 0) {
    record.unestablished_assertions = {
      count: unestablishedCount,
      reasons: unestablishedReasons,
    };
  }
  if (unclassified.length > 0) {
    record.unclassified_constructs = {
      count: unclassified.length,
      reasons: [...new Set(unclassified.map((finding) => finding.reason))],
    };
  }

  // WP3 plan task 1 (CT-INT-006, contract §3) — present-only declaration_state
  // for recognized state modifiers. Gap (a) disposition (contract §6): the state
  // is directly observed, so the field carries its own KNOWN availability while
  // this record's count availability/coverage stay deriveAvailability(
  // coverageStatus) (UNKNOWN/PARTIAL under the executability gap) and the
  // file-level aggregate (allScanned) is untouched.
  const declarationState = classifyDeclarationState(site);
  if (declarationState !== undefined) {
    record.declaration_state = declarationState;
  }

  // WP3 plan task 3 (CT-DET-001, contract §2) — present-only nondeterminism
  // signals observed in THIS declaration's body (collectNondeterminismSignals);
  // absent when none were observed, never `[]`, and never set on the file-level
  // aggregate (the allScanned gate is unchanged; R9, wire 0.6).
  if (entry.signals !== undefined && entry.signals.length > 0) {
    record.nondeterminism_signal = entry.signals;
  }

  // CT-EXC-001 — present-only exception_specificity for exception-accepting assertions.
  // Collected from findings that have exceptionSpecificity set (toThrow/rejects.toThrow).
  const exceptionSpecificities = findings
    .map((finding) => finding.exceptionSpecificity)
    .filter((spec): spec is ExceptionSpecificity => spec !== undefined);
  if (exceptionSpecificities.length > 0) {
    record.exception_specificity = exceptionSpecificities;
  }

  // Plan D.1 (K1) — DIRECT-tier static size proof candidates on this
  // declaration. The collector supplies the adjudication input only; it never
  // sets `established` or a verdict (Q1/ADR-048 §6).
  const directCandidates = findings
    .map((finding) => finding.proofCandidate)
    .filter(
      (candidate): candidate is LoopProofCandidate =>
        candidate !== undefined && candidate.bindingKey !== undefined && (candidate.expectLines?.length ?? 0) > 0,
    );

  // ADR-035 amendment 2026-11-18 — gap-vocabulary sibling signal record.
  // Emitted when the declaration has at least one recognized assertion (count
  // may be 0), so clean scopes reach PASS; absent when nothing is recognized
  // (custom-helper) so there is no signal to FAIL on. Availability is KNOWN by
  // construction (the signal is a presence-and-count fact, not a coverage
  // measurement); coverage carries the honest collector status.
  const scopeEvidence: Record<string, EvidenceRecord> = { [EVIDENCE_ASSERTION_COUNT]: record };
  if (recognized.length > 0) {
    scopeEvidence[EVIDENCE_UNESTABLISHED_ASSERTION] = makeEvidenceRecord({
      type: EVIDENCE_UNESTABLISHED_ASSERTION,
      value: unestablishedCount,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverage(coverageStatus),
      unestablished_assertions: { count: unestablishedCount, reasons: unestablishedReasons },
      evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
    });
  }

  // ADR-050 — mock_interception_unverified: emitted only when count > 0 (present-only).
  // Count = mock-dependent recognized assertions (mock binding or mock matcher).
  // Diagnostic context: the syntax of each mock-dependent assertion.
  const mockDependentFindings = recognized.filter((finding) => finding.mockDependent === true);
  const mockDependentCount = mockDependentFindings.length;
  if (mockDependentCount > 0) {
    const reasons = mockDependentFindings.map((finding) => `${finding.syntax} — ${finding.reason}`);
    scopeEvidence[EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED] = {
      type: EVIDENCE_MOCK_INTERCEPTION_UNVERIFIED,
      value: mockDependentCount,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverage(coverageStatus),
      evidenceStrength: EvidenceStrength.SYNTAX_OBSERVED,
      mock_interception_unverified: { count: mockDependentCount, reasons },
    };
  }
  // Plan D.1 (K1/K6) — DIRECT-tier `execution_proof` record for static size
  // proofs. CT-INT-003 admits it only when provenance DIRECT +
  // source_tier 'direct-static-size' + the in-loop expect marker (require-both).
  if (directCandidates.length > 0) {
    const lines = [...new Set(directCandidates.flatMap((candidate) => candidate.expectLines ?? []))].sort(
      (a, b) => a - b,
    );
    scopeEvidence.execution_proof = makeEvidenceRecord({
      type: 'execution_proof',
      value: lines.length,
      availability: Availability.KNOWN,
      provenance: Provenance.DIRECT,
      source: ANALYZER_ID,
      collector_version: COLLECTOR_VERSION,
      scope: ANALYSIS_SCOPE,
      coverage: coverage(coverageStatus),
      covered_assertion_lines: lines,
      source_tier: 'direct-static-size',
      location: { file: filePath, line: directCandidates[0].sizeLine ?? site.line },
      reason: `static size proof: ${directCandidates
        .map(
          (candidate) => `${candidate.bindingKey} non-empty (${candidate.sizeLiteral} at line ${candidate.sizeLine})`,
        )
        .join('; ')} — in-loop expect(s) at line(s) ${lines.join(', ')}`,
    });
  }
  const reason = gapped ? declarationGapReason(site) : coverageReason(unclassified, recognized, nonePresent, [site]);
  if (reason !== undefined) {
    record.reason = reason;
  }
  const first = findings[0];
  if (first !== undefined) {
    record.location = { file: filePath, line: first.line };
  }

  // Recognition completeness per declaration: a body we could not scan (not
  // an `it.todo`, whose body provably does not exist) is INCOMPLETE.
  const completeness =
    unclassified.length > 0 || isCapabilityGap(site.gap) ? Completeness.INCOMPLETE : Completeness.COMPLETE;

  const name = declarationName(site.declaration);
  return {
    test: {
      // Deterministic: file + declaration form + source line + per-line
      // declaration index. No clock, no randomness.
      id: `${filePath}#${name}@${site.line}:${index}`,
      name: site.name,
      line: site.line,
      declaration: name,
    },
    analysis: summary(AnalysisStatus.SUCCESS, completeness, declaredType),
    evidence: scopeEvidence,
    declaration_gap: gapped ? declarationGapReason(site) : null,
  };
}

function coverageReason(
  unclassified: AssertionFinding[],
  recognized: AssertionFinding[],
  nonePresent: boolean,
  declarations: DeclarationSite[],
): string | undefined {
  const parts: string[] = [];
  if (!nonePresent) {
    // A completed scan that found nothing is a finding, not a gap — but it
    // still has to report any declaration we could not fully cover.
    if (unclassified.length > 0) {
      parts.push(
        `${unclassified.length} assertion-like construct(s) could not be classified: ` +
          unclassified.map((finding) => `${finding.syntax} — ${finding.reason}`).join('; '),
      );
    }
    const unestablished = recognized.filter((finding) => !finding.established);
    if (unestablished.length > 0) {
      parts.push(
        `${unestablished.length} of ${recognized.length} recognized assertion(s) have unestablished executability: ` +
          unestablished.map((finding) => `${finding.syntax} — ${finding.reason}`).join('; '),
      );
    }
  }
  // F — recognized vs not-fully-supported declaration counts, always reported
  // so no `it`/`test` form is silently omitted from the record.
  const declared = declarations.filter((site) => site.gap !== 'none');
  if (declared.length > 0) {
    parts.push(
      `${declarations.length} test declaration(s) recognized, ${declared.length} not fully supported: ` +
        declared.map((site) => `${site.syntax} — ${declarationGapReason(site)}`).join('; '),
    );
  }
  return parts.length > 0 ? parts.join(' | ') : undefined;
}

/* ------------------------------------------------------------------ *
 * AST walk
 * ------------------------------------------------------------------ */

/**
 * F — every `it`/`test` declaration in the file, in source order, including the
 * forms the collector does not fully support. The walk descends through all
 * nodes, so a declaration nested inside `describe` is found.
 *
 * The callee shape is peeled (`it.each(t)(name, fn)`, ``it.each`row`(name, fn)``,
 * `it.skipIf(c)(name, fn)`) so all of them land here. A chained callee is
 * skipped: in `it.each(t)(name, fn)` the OUTER call is the declaration, and
 * counting the inner `it.each(t)` too would report one test twice.
 */
function findTestDeclarations(
  sourceFile: ts.SourceFile,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): DeclarationSite[] {
  const sites: DeclarationSite[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !isChainedCallee(node)) {
      const declaration = classifyTestDeclaration(node.expression, aliases, shadows);
      if (declaration !== null) {
        sites.push(declarationSite(sourceFile, node, declaration));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sites;
}

/** True when this call is only the callee half of a chained declaration. */
function isChainedCallee(node: ts.CallExpression): boolean {
  return ts.isCallExpression(node.parent) && node.parent.expression === node;
}

/**
 * E — the straight-line body, defined precisely.
 *
 * A test body is STRAIGHT-LINE when every statement it runs sits directly in
 * the body block, in source order, and nothing before it can divert control
 * flow. Concretely an assertion is straight-line when ALL of the following
 * hold:
 *
 *   1. it is a top-level statement of the test body (or the whole concise
 *      arrow body, `() => expect(x).toBe(1)`);
 *   2. no top-level `return` or `throw` precedes it in that block — the first
 *      such statement ends the straight-line region, and everything after it is
 *      unreachable;
 *   3. it is not nested inside a block or control-flow construct (`if`,
 *      `else`, loop, `try`/`catch`/`finally`, `switch`, `do`, labeled
 *      statement) — those may or may not run, and which is not establishable
 *      without control-flow analysis, which milestone-1 does not do;
 *   4. it is not inside a function nested in the body (arrow function, function
 *      expression or function declaration) — that is a callback;
 *   5. its enclosing declaration is a bare `it(name, fn)` / `test(name, fn)` —
 *      a modifier form (`each`, `skip`, `only`, ...) changes how often the body
 *      runs in ways milestone-1 does not model (F);
 *   6. it is not inside a NESTED declaration — a test declared in another test's
 *      body is its own scope and its own record, so its assertions are never
 *      counted for the outer test (plan task 7, hardening c).
 *
 * This is a syntactic shape test, not a dataflow analysis: no branch conditions,
 * loop trip counts or exception paths are evaluated. Anything failing a rule
 * above is still RECOGNIZED and reported; it is only `established` that it
 * loses. Presence alone never proves execution (KickOff:108-109).
 */
function scanTestBody(
  sourceFile: ts.SourceFile,
  body: ts.Node,
  declarationReason: string | undefined,
  declarations: ReadonlySet<ts.Node>,
  out: AssertionFinding[],
  mockBindings: ReadonlySet<string>,
  localNames: ReadonlySet<string>,
): void {
  if (ts.isBlock(body)) {
    // Rule 2 — first top-level return/throw ends the straight-line region. A
    // return nested in an `if` is conditional and proves nothing (rule 3).
    let haltAt = body.statements.length;
    body.statements.forEach((statement, index) => {
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
        haltAt = Math.min(haltAt, index);
      }
    });
    body.statements.forEach((statement, index) => {
      visit(statement, declarationReason ?? (index > haltAt ? REASON_AFTER_HALT : undefined), undefined);
    });
    return;
  }
  // Concise arrow body: () => expect(x).toBe(1)
  visit(body, declarationReason, undefined);

  /**
   * Carries the reason (if any) that everything below fails the definition
   * above. The OUTERMOST reason wins — a `return` above a callback is a
   * stronger statement about the assertion than the callback itself.
   */
  function visit(node: ts.Node, reason: string | undefined, candidate: LoopProofCandidate | undefined): void {
    // Rule 6 — declaration boundary: a finding belongs to AT MOST one
    // declaration. An `it` nested in a test body has its OWN site and its own
    // record, so scanning it here would count its assertions for the outer
    // test (plan task 7, hardening c).
    if (declarations.has(node)) {
      return;
    }
    const finding = describeAssertion(sourceFile, node, reason, mockBindings, localNames);
    if (finding !== null) {
      // Plan D (task 5) — candidate supply only, never `established` (Q1).
      if (candidate !== undefined) {
        finding.proofCandidate = candidate;
      }
      out.push(finding);
      return; // never descend into an assertion chain
    }
    if (isFunctionNode(node)) {
      // Rule 4 — a function nested inside the test body is a callback.
      ts.forEachChild(node, (child) => visit(child, reason ?? REASON_CALLBACK, candidate));
      return;
    }
    // Plan D (task 5) — D1 loop-candidate branch. Only at the OUTERMOST level
    // (`reason === undefined`): a loop already inside a callback/nested block
    // keeps that stronger reason. Candidate-only — never sets `established`.
    if (reason === undefined && visitLoopCandidate(node, out, visit)) {
      return;
    }
    // Rules 3 — control flow may or may not run; `isBlock` catches the braced
    // bodies those constructs hang their statements on.
    if (isControlFlow(node)) {
      ts.forEachChild(node, (child) => visit(child, reason ?? REASON_NESTED_BLOCK, candidate));
      return;
    }
    ts.forEachChild(node, (child) => visit(child, reason, candidate));
  }
}

/** Revert a tentative loop-candidate supply when the loop carried no recognised in-loop expect. */
function revertLoopCandidate(added: AssertionFinding[]): void {
  for (const finding of added) {
    delete finding.proofCandidate;
    if (finding.reason === REASON_LOOP_CANDIDATE) {
      finding.reason = REASON_NESTED_BLOCK;
    }
  }
}

/**
 * Plan D (task 5) — try the D1 loop-candidate branch at the outermost level.
 * Returns true when the node is a loop with a valid static non-empty proof and
 * was handled (whether or not an in-loop expect was recognised); false to fall
 * through to the control-flow branch.
 */
function visitLoopCandidate(
  node: ts.Node,
  out: AssertionFinding[],
  visitChild: (child: ts.Node, reason: string | undefined, candidate: LoopProofCandidate | undefined) => void,
): boolean {
  if (!isLoopStatement(node)) {
    return false;
  }
  const loopCandidate = loopProofCandidate(node) ?? directSizeLoopCandidate(node);
  if (loopCandidate === null) {
    return false;
  }
  const before = out.length;
  ts.forEachChild(node, (child) => visitChild(child, REASON_LOOP_CANDIDATE, loopCandidate));
  const added = out.slice(before);
  const recognizedInLoop = added.filter((addedFinding) => addedFinding.form !== null);
  if (recognizedInLoop.length > 0) {
    // Plan D.1 (K1) — the DIRECT proof record cites the in-loop expect lines.
    if (loopCandidate.bindingKey !== undefined) {
      loopCandidate.expectLines = [...new Set(recognizedInLoop.map((finding) => finding.line))].sort((a, b) => a - b);
    }
    return true; // recognized in-loop expect → candidate supplied
  }
  // No recognized in-loop expect: the loop is still just a nested block;
  // the tentative candidate is dropped (never a falsified proof).
  revertLoopCandidate(added);
  return true;
}

/** Constructs whose body is conditional, looping or guarded — never straight-line. */
function isControlFlow(node: ts.Node): boolean {
  return (
    ts.isBlock(node) ||
    ts.isIfStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isTryStatement(node) ||
    ts.isLabeledStatement(node)
  );
}

/** Plan D (task 5) — the loop forms D1 recognises (do-while is OUT of scope). */
function isLoopStatement(node: ts.Node): boolean {
  return ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isForStatement(node) || ts.isWhileStatement(node);
}

function loopBody(node: ts.Node): ts.Node | null {
  if (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) || ts.isWhileStatement(node)) {
    return node.statement;
  }
  return null;
}

function loopFormName(node: ts.Node): string {
  if (ts.isForOfStatement(node)) return 'for-of';
  if (ts.isForInStatement(node)) return 'for-in';
  if (ts.isForStatement(node)) return 'for';
  return 'while';
}

/**
 * Plan D (task 5) — D1 loop-candidate analysis. Returns the static non-empty
 * proof when the loop can be shown to run its body (non-empty literal
 * collection, literal object, or a positive numeric literal bound) AND the body
 * carries no control transfer and no nested callback; null otherwise
 * (unknown/empty iterable, `while(true)`, conditional break/return, nested
 * callback). Candidate-only per Q1 — never sets `established`.
 */
function loopProofCandidate(node: ts.Node): LoopProofCandidate | null {
  const proof = nonEmptyLoopProof(node);
  if (proof === null) {
    return null;
  }
  const body = loopBody(node);
  if (body === null || loopBodyHasDisqualifier(body)) {
    return null;
  }
  return { loopForm: loopFormName(node), proof };
}

/** Non-empty object literal proof, or null when it is absent or empty. */
function objectLiteralProof(object: ts.Expression): string | null {
  if (!ts.isObjectLiteralExpression(object) || object.properties.length === 0) {
    return null;
  }
  return `non-empty object literal (${object.properties.length} propert${object.properties.length === 1 ? 'y' : 'ies'})`;
}

/** Static non-empty proof for a loop, or null when the trip count is unknown. */
function nonEmptyLoopProof(node: ts.Node): string | null {
  if (ts.isForOfStatement(node)) {
    return literalCollectionProof(node.expression);
  }
  if (ts.isForInStatement(node)) {
    return objectLiteralProof(node.expression);
  }
  // index-`for` compares a counter to its bound; `while` tests the bound directly.
  if (ts.isForStatement(node)) {
    return numericBoundProof(node.condition);
  }
  if (ts.isWhileStatement(node)) {
    return numericBoundProof(node.expression);
  }
  return null;
}

/** Set/Map/WeakSet/WeakMap/Array constructors whose array argument proves non-empty. */
const COLLECTION_CONSTRUCTORS = ['Set', 'Map', 'WeakSet', 'WeakMap', 'Array'];

/** `[1, 2, 3]` — a literal array with ≥ 1 element. */
function arrayLiteralProof(expression: ts.Expression): string | null {
  if (!ts.isArrayLiteralExpression(expression)) {
    return null;
  }
  return expression.elements.length > 0 ? `non-empty array literal (${expression.elements.length} element(s))` : null;
}

/** The non-empty array literal passed as a constructor's first argument, or null. */
function nonEmptyArrayArg(newExpression: ts.NewExpression): ts.ArrayLiteralExpression | null {
  const arg = newExpression.arguments?.[0];
  if (arg === undefined || !ts.isArrayLiteralExpression(arg) || arg.elements.length === 0) {
    return null;
  }
  return arg;
}

/** `new Set([...])`, `new Map([...])`, ... — a known collection constructor with a non-empty array arg. */
function collectionConstructorProof(expression: ts.Expression): string | null {
  if (!ts.isNewExpression(expression)) {
    return null;
  }
  const callee = expression.expression;
  if (!ts.isIdentifier(callee) || !COLLECTION_CONSTRUCTORS.includes(callee.text)) {
    return null;
  }
  const arg = nonEmptyArrayArg(expression);
  if (arg === null) {
    return null;
  }
  return `non-empty ${callee.text} literal (${arg.elements.length} element(s))`;
}

/** `[1, 2, 3]`, `new Set([...])`, `new Map([...])` — a literal with ≥ 1 element. */
function literalCollectionProof(expression: ts.Expression): string | null {
  return arrayLiteralProof(expression) ?? collectionConstructorProof(expression);
}

/** Direction of a comparison: 'less' bounds on the right, 'greater' on the left. */
function comparisonDirection(kind: ts.SyntaxKind): 'less' | 'greater' | null {
  if (kind === ts.SyntaxKind.LessThanToken || kind === ts.SyntaxKind.LessThanEqualsToken) {
    return 'less';
  }
  if (kind === ts.SyntaxKind.GreaterThanToken || kind === ts.SyntaxKind.GreaterThanEqualsToken) {
    return 'greater';
  }
  return null;
}

/** A positive numeric literal bound proof, or null. */
function positiveNumericBound(bound: ts.Expression, direction: 'less' | 'greater'): string | null {
  return ts.isNumericLiteral(bound) && Number(bound.text) > 0
    ? `literal bound (${direction === 'less' ? '<' : '>'} ${bound.text})`
    : null;
}

/** `i < N` / `N > i` with N a positive numeric literal. */
function numericBoundProof(test: ts.Expression | undefined): string | null {
  if (test === undefined || !ts.isBinaryExpression(test)) {
    return null;
  }
  const direction = comparisonDirection(test.operatorToken.kind);
  if (direction === null) {
    return null;
  }
  // `i < N` (bound on the right) or `N > i` (bound on the left).
  const bound = direction === 'less' ? test.right : test.left;
  return positiveNumericBound(bound, direction);
}

/* ------------------------------------------------------------------ *
 * Plan D.1 — DIRECT-tier static size recognizers (K1/K2/K3/K4)
 * ------------------------------------------------------------------ */

/** A recognized strict size assertion (K3 forms only). */
interface SizeAssertion {
  bindingKey: string;
  sizeLiteral: string;
  nonZero: boolean;
  line: number;
}

/**
 * Plan D.1 (K2) — normalize an identifier/member-expression iterable to its
 * binding key text (`info`, `out.changedFunctions`). Computed/optional member
 * access and any non-static expression return null (rejected forms, K3).
 */
function staticBindingKey(expr: ts.Expression): string | null {
  if (ts.isIdentifier(expr)) {
    return expr.text;
  }
  if (ts.isPropertyAccessExpression(expr) && expr.questionDotToken === undefined) {
    const base = staticBindingKey(expr.expression);
    return base === null ? null : `${base}.${expr.name.text}`;
  }
  return null;
}

/** `<key>.length` target of a size matcher (`expect(info.length)`), or null. */
function lengthBindingKey(target: ts.Expression): string | null {
  if (!ts.isPropertyAccessExpression(target) || target.questionDotToken !== undefined) {
    return null;
  }
  return target.name.text === 'length' ? staticBindingKey(target.expression) : null;
}

/** The single numeric literal argument of a matcher call, or null. */
function numericArg(call: ts.CallExpression): number | null {
  const arg = call.arguments.length === 1 ? call.arguments[0] : undefined;
  return arg !== undefined && ts.isNumericLiteral(arg) ? Number(arg.text) : null;
}

/** Unwrap a `.not` receiver: the base expression plus whether `.not` was present. */
function unwrapNot(receiver: ts.Expression): { base: ts.Expression; negated: boolean } {
  if (ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'not') {
    return { base: receiver.expression, negated: true };
  }
  return { base: receiver, negated: false };
}

/** `expect(<target>)` call with exactly one argument, or null. */
function singleArgExpectCall(expr: ts.Expression): ts.CallExpression | null {
  if (!ts.isCallExpression(expr) || !ts.isIdentifier(expr.expression) || expr.expression.text !== 'expect') {
    return null;
  }
  return expr.arguments.length === 1 ? expr : null;
}

/** `expect(<target>)[.not].<matcher>()` receiver decomposition, or null. */
function expectSizeReceiver(call: ts.CallExpression): { target: ts.Expression; negated: boolean } | null {
  if (!ts.isPropertyAccessExpression(call.expression)) {
    return null;
  }
  const { base, negated } = unwrapNot(call.expression.expression);
  const expectCall = singleArgExpectCall(base);
  return expectCall === null ? null : { target: expectCall.arguments[0], negated };
}

/**
 * Plan D.1 (K3 strict forms) — the binding key when a statement is one of the
 * exact size-assertion forms; null otherwise. Truthiness / toBeDefined alone
 * are NOT size assertions.
 */
/** Matcher -> numeric bound predicate for `.length` size forms (K3). */
const LENGTH_SIZE_MATCHERS: Readonly<Record<string, (n: number) => boolean>> = {
  toBeGreaterThan: (n) => n === 0,
  toBeGreaterThanOrEqual: (n) => n === 1,
  toEqual: (n) => n > 0,
};

/** Negated K3 form: `not.toHaveLength(0)` on the collection itself. */
function negatedSizeKey(matcher: string, n: number, target: ts.Expression): string | null {
  return matcher === 'toHaveLength' && n === 0 ? staticBindingKey(target) : null;
}

/** Positive K3 forms: `toHaveLength(n>0)` or a `.length` matcher bound. */
function positiveSizeKey(matcher: string, n: number, target: ts.Expression): string | null {
  if (matcher === 'toHaveLength') {
    return n > 0 ? staticBindingKey(target) : null;
  }
  const accepts = LENGTH_SIZE_MATCHERS[matcher];
  return accepts !== undefined && accepts(n) ? lengthBindingKey(target) : null;
}

function sizeAssertionKey(
  matcher: string,
  n: number,
  receiver: { target: ts.Expression; negated: boolean },
): string | null {
  return receiver.negated ? negatedSizeKey(matcher, n, receiver.target) : positiveSizeKey(matcher, n, receiver.target);
}

/** The property-access matcher call of a statement (`expect(x).m(...)`), or null. */
function statementMatcherCall(stmt: ts.Statement): { call: ts.CallExpression; matcher: string } | null {
  const call = ts.isExpressionStatement(stmt) ? stmt.expression : undefined;
  if (call === undefined || !ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) {
    return null;
  }
  return { call, matcher: call.expression.name.text };
}

/** The numeric bound and expect receiver of a matcher call, or null. */
function sizeAssertionArgs(
  call: ts.CallExpression,
): { n: number; receiver: { target: ts.Expression; negated: boolean } } | null {
  const n = numericArg(call);
  const receiver = expectSizeReceiver(call);
  return n === null || receiver === null ? null : { n, receiver };
}

/** A statement that is a strict size assertion (K3), or null. */
function expectSizeAssertion(stmt: ts.Statement): SizeAssertion | null {
  const matcherCall = statementMatcherCall(stmt);
  if (matcherCall === null) {
    return null;
  }
  const args = sizeAssertionArgs(matcherCall.call);
  if (args === null) {
    return null;
  }
  const key = sizeAssertionKey(matcherCall.matcher, args.n, args.receiver);
  if (key === null) {
    return null;
  }
  const line = stmt.getSourceFile().getLineAndCharacterOfPosition(stmt.getStart()).line + 1;
  const literal = `${args.receiver.negated ? 'not.' : ''}${matcherCall.matcher}(${args.n})`;
  return { bindingKey: key, sizeLiteral: literal, nonZero: true, line };
}

/** Methods that mutate their receiver (K2 disqualifier list). */
const TS_MUTATING_METHODS: ReadonlySet<string> = new Set([
  'push',
  'pop',
  'shift',
  'unshift',
  'splice',
  'sort',
  'reverse',
  'fill',
  'copyWithin',
  'set',
  'add',
  'delete',
  'clear',
]);

/** Whitespace-free source text of a node, for binding-key comparison. */
function bindingText(node: ts.Node): string {
  return node.getText().replace(/\s+/g, '');
}

/** Text refers to the binding or a member/subscript of it (or its root reassigned). */
function matchesBinding(text: string, key: string): boolean {
  const t = text.trim();
  return (
    t === key ||
    t.startsWith(`${key}.`) ||
    t.startsWith(`${key}[`) ||
    key.startsWith(`${t}.`) ||
    key.startsWith(`${t}[`)
  );
}

/** Assignment operator kinds (`=` and the compound forms). */
const TS_ASSIGNMENT_OPERATORS: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** Assignment / compound-assignment write to the binding. */
function isAssignmentWrite(node: ts.Node, key: string): boolean {
  return (
    ts.isBinaryExpression(node) &&
    TS_ASSIGNMENT_OPERATORS.has(node.operatorToken.kind) &&
    matchesBinding(bindingText(node.left), key)
  );
}

/** `++`/`--` write to the binding. */
function isUpdateWrite(node: ts.Node, key: string): boolean {
  if (!ts.isPrefixUnaryExpression(node) && !ts.isPostfixUnaryExpression(node)) {
    return false;
  }
  const writes = node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken;
  return writes && matchesBinding(bindingText(node.operand), key);
}

/** `delete binding.x` write to the binding. */
function isDeleteWrite(node: ts.Node, key: string): boolean {
  return ts.isDeleteExpression(node) && matchesBinding(bindingText(node.expression), key);
}

/** A write to the binding: assignment, compound assignment, ++/--, delete. */
function isBindingWrite(node: ts.Node, key: string): boolean {
  return isAssignmentWrite(node, key) || isUpdateWrite(node, key) || isDeleteWrite(node, key);
}

/** A mutating method call on the binding/member target. */
function isBindingMutation(node: ts.Node, key: string): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) {
    return false;
  }
  const callee = node.expression;
  return TS_MUTATING_METHODS.has(callee.name.text) && matchesBinding(bindingText(callee.expression), key);
}

/** `const v = arr` / `v = arr` — an alias copy of the binding (K2). */
function isAliasCopy(node: ts.Node, key: string): boolean {
  if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
    return bindingText(node.initializer) === key;
  }
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    bindingText(node.right) === key
  );
}

/** True when a statement between the size assertion and the loop touches the binding. */
function disqualifiesBinding(stmt: ts.Statement, key: string): boolean {
  let found = false;
  const check = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (isBindingWrite(node, key) || isBindingMutation(node, key) || isAliasCopy(node, key)) {
      found = true;
      return;
    }
    node.forEachChild(check);
  };
  check(stmt);
  return found;
}

/** The iterable binding key of a `for-of` node, or null. */
function forOfBindingKey(node: ts.Node): string | null {
  return ts.isForOfStatement(node) ? staticBindingKey(node.expression) : null;
}

/** The enclosing block statement of a loop, or null. */
function loopStatementBlock(node: ts.Node): ts.Block | null {
  const parent = node.parent;
  return parent !== undefined && ts.isBlock(parent) ? parent : null;
}

/** The loop's binding key, parent statement list and position, or null. */
function loopBlockPosition(
  node: ts.Node,
): { key: string; statements: ts.NodeArray<ts.Statement>; index: number } | null {
  const key = forOfBindingKey(node);
  const block = loopStatementBlock(node);
  if (key === null || block === null) {
    return null;
  }
  const index = block.statements.indexOf(node as ts.Statement);
  return index < 0 ? null : { key, statements: block.statements, index };
}

/** One preceding statement: a matching size assertion, a reject, or a skip. */
function scanPrecedingStatement(stmt: ts.Statement, key: string): SizeAssertion | 'stop' | null {
  const size = expectSizeAssertion(stmt);
  if (size === null) {
    return disqualifiesBinding(stmt, key) ? 'stop' : null;
  }
  return size.bindingKey === key ? size : null;
}

/** The nearest preceding matching size assertion, or null on an intervening disqualifier. */
function precedingSizeAssertion(
  statements: ts.NodeArray<ts.Statement>,
  index: number,
  key: string,
): SizeAssertion | null {
  for (let i = index - 1; i >= 0; i -= 1) {
    const found = scanPrecedingStatement(statements[i], key);
    if (found === 'stop') {
      return null;
    }
    if (found !== null) {
      return found;
    }
  }
  return null;
}

/** The loop body runs without control transfer or nested callback. */
function loopBodyProvablyRuns(node: ts.Node): boolean {
  const body = loopBody(node);
  return body !== null && !loopBodyHasDisqualifier(body);
}

function directCandidate(node: ts.Node, key: string, size: SizeAssertion): LoopProofCandidate {
  return {
    loopForm: loopFormName(node),
    proof: `static size assertion on '${key}' (${size.sizeLiteral})`,
    bindingKey: key,
    sizeLiteral: size.sizeLiteral,
    nonZero: size.nonZero,
    sizeLine: size.line,
  };
}

/**
 * Plan D.1 (K1/K4) — DIRECT-tier candidate for a `for-of` over an identifier or
 * member expression, when the nearest preceding straight-line sibling size
 * assertion (same block, K4) proves that binding non-empty and no statement
 * between it and the loop writes/aliases/mutates the binding (K2). Size
 * assertions inside a loop body never reach here (only preceding siblings are
 * scanned). Null when any precondition fails.
 */
function directSizeLoopCandidate(node: ts.Node): LoopProofCandidate | null {
  const position = loopBlockPosition(node);
  if (position === null) {
    return null;
  }
  const size = precedingSizeAssertion(position.statements, position.index, position.key);
  if (size === null || !loopBodyProvablyRuns(node)) {
    return null;
  }
  return directCandidate(node, position.key, size);
}

/** A statement that transfers control out of the loop body or skips an iteration. */
function isControlTransfer(node: ts.Node): boolean {
  return (
    ts.isBreakStatement(node) || ts.isContinueStatement(node) || ts.isReturnStatement(node) || ts.isThrowStatement(node)
  );
}

/** A nested function — a callback whose execution a loop trip does not establish. */
function isFunctionNode(node: ts.Node): boolean {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node);
}

/**
 * Plan D (task 5) — a loop body whose contained assertion is not guaranteed to
 * execute stays unestablished: any control transfer (break/continue/return/
 * throw) or a nested function (callback) disqualifies the loop.
 */
function loopBodyHasDisqualifier(body: ts.Node): boolean {
  let found = false;
  const walk = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (isControlTransfer(node) || isFunctionNode(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, walk);
  };
  walk(body);
  return found;
}

function collectTestBodyFindings(
  sourceFile: ts.SourceFile,
  aliases: ReadonlyMap<string, string>,
  shadows: ReadonlySet<string>,
): DeclarationFindings[] {
  const sites = findTestDeclarations(sourceFile, aliases, shadows);
  // Every declaration call in the file — a scan stops at these, so one finding
  // can belong to at most one declaration (plan task 7, hardening c).
  const declarations = new Set<ts.Node>(sites.map((site) => site.node));
  const perDeclaration: DeclarationFindings[] = [];
  // Per-line declaration index — two declarations on the SAME line would
  // otherwise share an id, shortcut: one counter per line, incremented in
  // source order (`sites` is already in source order).
  const perLine = new Map<number, number>();
  for (const site of sites) {
    // Findings land in THIS site's own array — never in a shared one, so an
    // assertion in one declaration's body cannot be counted for a sibling.
    const findings: AssertionFinding[] = [];
    if (site.body !== null) {
      // Rule 5 — a modifier form gates every assertion in its body; the
      // conditional/aliased REPORTED forms gate the same way (they are the
      // same unsupported-form class, just named for the construct).
      const declarationReason =
        site.gap === 'unsupported-form' || site.gap === 'conditional' || site.gap === 'aliased'
          ? declarationGapReason(site)
          : undefined;
      const mockBindings = collectMockBindings(site.body);
      const localNames = collectLocalNames(site.body);
      scanTestBody(sourceFile, site.body, declarationReason, declarations, findings, mockBindings, localNames);
    }
    // WP3 plan task 3 (CT-DET-001, contract §2) — nondeterminism source
    // signals: a per-declaration observation over the SAME body (present-only,
    // never an empty array on the record).
    const signals = site.body === null ? undefined : collectNondeterminismSignals(sourceFile, site.body, declarations);
    const index = perLine.get(site.line) ?? 0;
    perLine.set(site.line, index + 1);
    perDeclaration.push(
      signals !== undefined && signals.length > 0 ? { site, findings, index, signals } : { site, findings, index },
    );
  }
  return perDeclaration;
}

/* ------------------------------------------------------------------ *
 * WP3 plan task 3 (CT-DET-001, contract §2) — nondeterminism signals
 * ------------------------------------------------------------------ */

/** High-confidence calls (ruling R4): dotted callee text → signal kind. */
const HIGH_CONFIDENCE_CALLS: ReadonlyMap<string, NondeterminismSignalKind> = new Map([
  ['Math.random', 'unseeded_randomness'],
  ['crypto.getRandomValues', 'unseeded_randomness'],
  ['crypto.randomUUID', 'unseeded_randomness'],
  ['Date.now', 'wall_clock_read'],
  ['performance.now', 'wall_clock_read'],
]);

/** Informational timing waits (ruling R5). `waitFor` counts only with time args. */
const TIMING_CALLS = new Set(['setTimeout', 'setInterval', 'waitFor']);

/** Receivers whose `.useFakeTimers()` call is statically decidable (contract §2.2). */
const DECIDABLE_FAKE_TIMER_RECEIVERS = new Set(['jest', 'vi', 'sinon']);

/** Dotted text for an identifier/property-access chain; null for anything else. */
function propertyPath(node: ts.Expression): string | null {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) {
    const base = propertyPath(node.expression);
    return base === null ? null : `${base}.${node.name.text}`;
  }
  return null;
}

/** A statically constant seed argument (contract §2.2: visible constant seed). */
function isStaticLiteral(node: ts.Expression): boolean {
  return (
    ts.isNumericLiteral(node) ||
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      node.operator === ts.SyntaxKind.MinusToken &&
      ts.isNumericLiteral(node.operand))
  );
}

/**
 * Fake-timer setup classification (contract §2.2): 'decidable' = a direct
 * `jest|vi|sinon.useFakeTimers()` call; 'uncertain' = an unresolvable receiver
 * (a bare `useFakeTimers()`) — the uncertain-exemption carrier, recorded and
 * never silently dropped.
 */
function fakeTimerKind(callee: ts.Expression): 'decidable' | 'uncertain' | null {
  if (ts.isIdentifier(callee)) {
    return callee.text === 'useFakeTimers' ? 'uncertain' : null;
  }
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'useFakeTimers') {
    const receiver = callee.expression;
    return ts.isIdentifier(receiver) && DECIDABLE_FAKE_TIMER_RECEIVERS.has(receiver.text) ? 'decidable' : 'uncertain';
  }
  return null;
}

interface SignalExemption {
  exempt: boolean;
  exemption_decidable: boolean;
  exemption_reason?: string;
}

/**
 * Recognize the contract §2 signal set in ONE declaration body (contract §7
 * fixture classes). Two passes: pass 1 decides the static exemption context
 * (constant seed / fake timers) over the WHOLE same-test body — a global setup
 * in another file is never visible here (§2.2); pass 2 records each observed
 * signal with its own source location. Dynamic access (`globalThis['Date']
 * ['now']()`, `eval('Date.now()')`) and unknown APIs produce NO signal (§2
 * not-classified row). Declaration-nested sites are skipped so a signal never
 * lands on a sibling declaration.
 */
function collectNondeterminismSignals(
  sourceFile: ts.SourceFile,
  body: ts.Node,
  declarations: ReadonlySet<ts.Node>,
): NondeterminismSignal[] {
  // Pass 1 — exemption context (contract §2.2, decided statically, same test).
  let constantSeed = false;
  let cleanFakeTimer: string | undefined;
  let uncertainFakeTimer = false;
  const scanExemptionContext = (node: ts.Node, conditional: boolean): void => {
    if (declarations.has(node)) return;
    if (ts.isCallExpression(node)) {
      const calleeText = propertyPath(node.expression);
      if (calleeText !== null && calleeText.endsWith('.seed') && node.arguments.length > 0) {
        // §2.2: a computed/imported seed is NOT constant → decidable, unseeded.
        if (isStaticLiteral(node.arguments[0])) constantSeed = true;
      }
      const kind = fakeTimerKind(node.expression);
      if (kind === 'decidable' && !conditional) {
        cleanFakeTimer = cleanFakeTimer ?? calleeText ?? 'useFakeTimers';
      } else if (kind !== null) {
        // A setup whose scope is not statically straight-line cannot be decided.
        uncertainFakeTimer = true;
      }
    }
    const nextConditional = conditional || isControlFlow(node) || isFunctionNode(node);
    ts.forEachChild(node, (child) => scanExemptionContext(child, nextConditional));
  };
  // The body root's own Block-ness must NOT mark its DIRECT statements
  // conditional: a test body's top-level statements run straight-line (the
  // same rule scanTestBody applies to assertions). Nested blocks, control flow
  // and callbacks below the root stay conditional — matching the repo's
  // established "nested block ≠ established" conservatism.
  if (ts.isBlock(body)) {
    body.statements.forEach((statement) =>
      scanExemptionContext(statement, isControlFlow(statement) || isFunctionNode(statement)),
    );
  } else {
    scanExemptionContext(body, false);
  }

  const randomnessExemption = (): SignalExemption =>
    constantSeed
      ? {
          exempt: true,
          exemption_decidable: true,
          exemption_reason: 'constant seed statically visible in the same test',
        }
      : { exempt: false, exemption_decidable: true };

  const clockExemption = (): SignalExemption =>
    cleanFakeTimer !== undefined
      ? { exempt: true, exemption_decidable: true, exemption_reason: `${cleanFakeTimer} configured in the same test` }
      : uncertainFakeTimer
        ? {
            exempt: false,
            exemption_decidable: false,
            exemption_reason: 'fake-timer setup referenced but its scope could not be decided statically',
          }
        : { exempt: false, exemption_decidable: true };

  const signals: NondeterminismSignal[] = [];
  const record = (
    node: ts.Node,
    tier: NondeterminismTier,
    signal_kind: NondeterminismSignalKind,
    api: string,
    exemption: SignalExemption,
  ): void => {
    const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    signals.push({
      tier,
      signal_kind,
      api,
      exempt: exemption.exempt,
      exemption_decidable: exemption.exemption_decidable,
      ...(exemption.exemption_reason === undefined ? {} : { exemption_reason: exemption.exemption_reason }),
      location: { file: sourceFile.fileName, line },
    });
  };

  // Pass 2 — the signals themselves, in source order (deterministic).
  const scanSignals = (node: ts.Node): void => {
    if (declarations.has(node)) return;
    if (ts.isCallExpression(node)) {
      const calleeText = propertyPath(node.expression);
      if (calleeText !== null) {
        const high = HIGH_CONFIDENCE_CALLS.get(calleeText);
        if (high !== undefined) {
          record(
            node,
            'high-confidence',
            high,
            calleeText,
            high === 'unseeded_randomness' ? randomnessExemption() : clockExemption(),
          );
        } else if (TIMING_CALLS.has(calleeText) && (calleeText !== 'waitFor' || node.arguments.length >= 2)) {
          record(node, 'informational', 'timing_wait', calleeText, clockExemption());
        }
      }
      // Element-access callees and eval(...) fall through: dynamic access, no signal.
    } else if (ts.isPropertyAccessExpression(node) && propertyPath(node.expression) === 'process.env') {
      record(node, 'informational', 'environment_dependency', `process.env.${node.name.text}`, {
        exempt: false,
        exemption_decidable: true,
      });
    } else if (
      ts.isElementAccessExpression(node) &&
      propertyPath(node.expression) === 'process.env' &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      record(node, 'informational', 'environment_dependency', `process.env['${node.argumentExpression.text}']`, {
        exempt: false,
        exemption_decidable: true,
      });
    }
    ts.forEachChild(node, scanSignals);
  };
  scanSignals(body);
  return signals;
}

const MOCK_INTERACTION_MATCHERS = new Set([
  'toHaveBeenCalled',
  'toHaveBeenCalledWith',
  'toHaveBeenCalledTimes',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
  'toBeCalled',
  'toBeCalledWith',
]);

function isDirectMockFactoryCall(node: ts.CallExpression): boolean {
  const callee = node.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return false;
  const obj = callee.expression.text;
  const prop = callee.name.text;
  if ((obj === 'jest' || obj === 'vi') && (prop === 'fn' || prop === 'spyOn' || prop === 'mock')) return true;
  if (obj === 'mock' && prop === 'module') return true;
  return false;
}

function isMockFactoryCall(node: ts.Node): boolean {
  if (!ts.isCallExpression(node)) return false;
  if (isDirectMockFactoryCall(node)) return true;
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee)) {
    return isMockFactoryCall(callee.expression);
  }
  return false;
}

function rootIdentifierName(node: ts.Node): string | null {
  let cur: ts.Node = node;
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = cur.expression;
  }
  if (ts.isCallExpression(cur)) {
    return rootIdentifierName(cur.expression);
  }
  return ts.isIdentifier(cur) ? cur.text : null;
}

function collectMockBindings(body: ts.Node): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (isMockFactoryCall(node.initializer)) {
        names.add(node.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return names;
}

function findExpectArg(node: ts.CallExpression): ts.Expression | null {
  let cur: ts.Node = node.expression;
  // shortcut: defensive descent ceiling for pathological deep expect chains; normal chains resolve in 1-3 hops.
  for (let i = 0; i < 12; i++) {
    if (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
      const recv = cur.expression;
      if (ts.isCallExpression(recv) && ts.isIdentifier(recv.expression) && recv.expression.text === 'expect') {
        return recv.arguments[0] ?? null;
      }
      cur = recv;
      continue;
    }
    if (ts.isCallExpression(cur)) {
      if (ts.isIdentifier(cur.expression) && cur.expression.text === 'expect') {
        return cur.arguments[0] ?? null;
      }
      cur = cur.expression;
      continue;
    }
    break;
  }
  return null;
}

function matcherNameOf(node: ts.CallExpression): string | null {
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteral(callee.argumentExpression)) {
    return callee.argumentExpression.text;
  }
  return null;
}

function isMockDependentAssertion(
  node: ts.CallExpression,
  form: string | null,
  mockBindings: ReadonlySet<string>,
): boolean {
  if (form === null) return false;
  const matcher = matcherNameOf(node);
  if (matcher !== null && MOCK_INTERACTION_MATCHERS.has(matcher)) return true;
  const arg = findExpectArg(node);
  if (arg === null) return false;
  const root = rootIdentifierName(arg);
  return root !== null && mockBindings.has(root);
}

/**
 * CT-EXC-001 — collect local variable names in a test body.
 * Used to distinguish between type references and variable references
 * in exception specificity classification.
 */
function collectLocalNames(node: ts.Node, out: Set<string> = new Set()): Set<string> {
  collectFromNode(node, out);
  return out;
}

function collectFromNode(node: ts.Node, out: Set<string>): void {
  collectVariableDeclaration(node, out);
  collectFunctionParams(node, out);
  collectLoopVars(node, out);
  ts.forEachChild(node, (child) => collectFromNode(child, out));
}

function collectVariableDeclaration(node: ts.Node, out: Set<string>): void {
  if (!ts.isVariableDeclaration(node)) return;
  if (ts.isIdentifier(node.name)) {
    out.add(node.name.text);
  } else {
    collectDestructuredNames(node.name, out);
  }
}

function collectDestructuredNames(pattern: ts.ObjectBindingPattern | ts.ArrayBindingPattern, out: Set<string>): void {
  for (const elem of pattern.elements) {
    const name = (elem as { name?: ts.Identifier }).name;
    if (name) out.add(name.text);
  }
}

function collectFunctionParams(node: ts.Node, out: Set<string>): void {
  if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isArrowFunction(node)) return;
  for (const param of node.parameters) {
    if (ts.isIdentifier(param.name)) out.add(param.name.text);
  }
}

function collectLoopVars(node: ts.Node, out: Set<string>): void {
  if (ts.isForOfStatement(node) && ts.isIdentifier(node.expression)) {
    out.add(node.expression.getText());
  }
  if (ts.isForInStatement(node) && ts.isIdentifier(node.expression)) {
    out.add(node.expression.getText());
  }
}

/**
 * CT-EXC-001 — classify exception specificity for toThrow/rejects.toThrow assertions.
 *
 * R6 classification:
 *   - omitted → no argument to toThrow()
 *   - base-class → Error/Exception/BaseException (or framework default)
 *   - specific-subclass → a specific error class like TypeError
 *   - dynamic → a variable/identifier (not a literal class reference)
 */
function classifyExceptionSpecificity(
  sourceFile: ts.SourceFile,
  node: ts.CallExpression,
  form: string,
  localNames: ReadonlySet<string>,
): ExceptionSpecificity | null {
  // Only classify for exception-accepting forms
  if (form !== 'expect-to-throw' && form !== 'expect-rejects-to-throw') {
    return null;
  }

  const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
  const location: EvidenceLocation = { file: sourceFile.fileName, line };

  // Get the toThrow call itself (unwrap any .not)
  const toThrowCall = getToThrowCall(node);
  if (toThrowCall === null) return null;

  // Check for argument
  const args = toThrowCall.arguments;
  if (args.length === 0) {
    // toThrow() with no argument → omitted
    return {
      form: form === 'expect-to-throw' ? 'toThrow' : 'rejects.toThrow',
      expected: 'omitted',
      is_base_class: true,
      literal: false,
      location,
    };
  }

  const arg = args[0];
  if (arg === undefined) return null;

  // Check if it's a literal identifier (class reference)
  if (ts.isIdentifier(arg)) {
    const typeName = arg.text;
    // Check if it's a local variable → dynamic
    if (localNames.has(typeName)) {
      return {
        form: form === 'expect-to-throw' ? 'toThrow' : 'rejects.toThrow',
        expected: 'dynamic',
        is_base_class: false,
        literal: false,
        location,
      };
    }
    const isBaseClass = isBaseExceptionClass(typeName);
    return {
      form: form === 'expect-to-throw' ? 'toThrow' : 'rejects.toThrow',
      expected: isBaseClass ? 'base-class' : 'specific-subclass',
      expected_type: typeName,
      is_base_class: isBaseClass,
      literal: true,
      location,
    };
  }

  // Variable/expression → dynamic
  return {
    form: form === 'expect-to-throw' ? 'toThrow' : 'rejects.toThrow',
    expected: 'dynamic',
    is_base_class: false,
    literal: false,
    location,
  };
}

/**
 * Get the toThrow call from an expect chain, handling .not negation.
 * Returns the toThrow call expression or null if not found.
 */
function getToThrowCall(node: ts.CallExpression): ts.CallExpression | null {
  let current: ts.Node | undefined = node;
  while (current !== undefined) {
    if (ts.isCallExpression(current)) {
      const callee = current.expression;
      if (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === 'toThrow') return current;
        if (isNotToThrow(callee)) return callee.expression as unknown as ts.CallExpression;
      }
    }
    current = getParentNode(current);
  }
  return null;
}

function isNotToThrow(callee: ts.PropertyAccessExpression): boolean {
  return (
    callee.name.text === 'not' &&
    ts.isPropertyAccessExpression(callee.expression) &&
    callee.expression.name.text === 'toThrow'
  );
}

function getParentNode(node: ts.Node): ts.Node | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.expression;
  if (ts.isCallExpression(node)) return node.expression as ts.Node;
  return undefined;
}

/**
 * Check if a type name is a base exception class (Error, Exception, BaseException).
 */
function isBaseExceptionClass(typeName: string): boolean {
  return typeName === 'Error' || typeName === 'Exception' || typeName === 'BaseException';
}

function describeAssertion(
  sourceFile: ts.SourceFile,
  node: ts.Node,
  executability: string | undefined,
  mockBindings: ReadonlySet<string>,
  localNames: ReadonlySet<string>,
): AssertionFinding | null {
  if (!ts.isCallExpression(node)) {
    return null;
  }

  const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const form = classifyForm(node);
  if (form !== null) {
    const finding: AssertionFinding = {
      form,
      established: executability === undefined,
      reason: executability ?? '',
      syntax: shortText(sourceFile, node),
      line,
      mockDependent: isMockDependentAssertion(node, form, mockBindings),
    };
    // CT-EXC-001 — classify exception specificity for toThrow/rejects.toThrow
    const specificity = classifyExceptionSpecificity(sourceFile, node, form, localNames);
    if (specificity !== null) {
      finding.exceptionSpecificity = specificity;
    }
    return finding;
  }

  // expect(x)[matcher]() — the matcher name is computed, not resolvable here.
  if (ts.isElementAccessExpression(node.expression) && isExpectChain(node)) {
    return {
      form: null,
      established: false,
      reason: 'computed matcher cannot be resolved statically',
      syntax: shortText(sourceFile, node),
      line,
    };
  }

  // expect(x).<unsupported matcher>() — an expect chain we do not support.
  if (isExpectChain(node)) {
    return {
      form: null,
      established: false,
      reason: 'expect matcher is not one of the supported assertion forms',
      syntax: shortText(sourceFile, node),
      line,
    };
  }

  // assert.equal(x, y) — assertion API from outside the supported forms.
  const namespace = rootIdentifier(node);
  if (namespace !== null && UNSUPPORTED_ASSERTION_NAMESPACES.includes(namespace)) {
    return {
      form: null,
      established: false,
      reason: `'${namespace}' is not a supported assertion form`,
      syntax: shortText(sourceFile, node),
      line,
    };
  }

  // P1-7 (docs/limitations.md §7) — customAssert.equal(x, y): a member call
  // rooted at an ASSERTION-LIKE identifier that is not one of the recognized
  // namespaces is an unknown assertion namespace. It is recorded as an
  // unclassified construct (same form:null path as the branches above) instead
  // of being silently dropped. The vocabulary is the existing
  // CUSTOM_HELPER_NAME_PATTERNS list, applied to the namespace root, so no
  // second allowlist is introduced.
  if (namespace !== null && CUSTOM_HELPER_NAME_PATTERNS.some((pattern) => pattern.test(namespace))) {
    return {
      form: null,
      established: false,
      reason: `assertion namespace '${namespace}' is not one of the recognized assertion namespaces`,
      syntax: shortText(sourceFile, node),
      line,
    };
  }

  // expectValidUser(user) — custom helper, unresolvable in `test-body` scope (A1).
  if (looksLikeCustomHelper(node)) {
    return {
      form: null,
      established: false,
      reason: 'custom assertion helper is out of the declared test-body scope',
      syntax: shortText(sourceFile, node),
      line,
    };
  }

  return null;
}
