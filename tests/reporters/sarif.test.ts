/**
 * SARIF reporter tests (WP4.3, roadmap:1157-1184).
 *
 * The reporter serializes the engine's findings into a SARIF 2.1.0 log; it
 * never decides a verdict. These tests pin:
 *
 *   1. the SARIF envelope (deterministic, no clock);
 *   2. the result → level mapping, derived from the RULE RESULT only, never from
 *      the rule's declared severity (roadmap: severity ≠ result);
 *   3. location presence/absence (findings without a location get NO locations);
 *   4. the diagnostics decision — UNSUPPORTED/FAILED analysis states live on the
 *      RUN, never as a synthetic rule result.
 *
 * Validation: the golden and generated logs are validated with ajv against the
 * vendored SARIF 2.1.0 schema (tests/reporters/fixtures/sarif-2.1.0.schema.json,
 * fetched from json.schemastore.org) with zero violations; the older structural
 * shape assertions are kept alongside as a fast sanity check.
 */

import Ajv from 'ajv';
import {
  SARIF_LEVEL_BY_RESULT,
  SARIF_SCHEMA_URI,
  SARIF_TOOL_NAME,
  SARIF_VERSION,
  toSarif,
  toSarifRuns,
} from '../../src/reporters/sarif';
import { evaluateRule, evaluateTests } from '../../src/core/evaluation';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestScopeResult,
  TestType,
} from '../../src/core/analysis';
import {
  Availability,
  CollectionStatus,
  EvidenceLocation,
  EvidenceRecord,
  EvidenceStrength,
  Provenance,
} from '../../src/core/evidence';
import { RuleMetadata } from '../../src/core/rule';
import { RuleResult } from '../../src/core/result';
import { collectAnalysis } from '../../src/adapters/typescript/collector';
import { CT_INT_001 } from '../../src/rules/ct-int-001';
import { createDefaultCheckRunner } from '../../src/application/composition';
import { readFileSync } from 'fs';
import { join } from 'path';

/** The real check pipeline over the composed built-in application. */
const runAnalysis = createDefaultCheckRunner();

/** Severity 'error' on purpose: the level must come from the RESULT, not this. */
const RULE: RuleMetadata = {
  id: 'CT-TEST-000',
  name: 'reporter-test-rule',
  category: 'integrity',
  description: 'Synthetic rule used only to pin the SARIF envelope.',
  applies_to: [TestType.UNIT],
  required_evidence: ['assertion_count'],
  analysis_scope: 'test-body',
  minimum_evidence_completeness: CollectionStatus.COMPLETE,
  unknown_evidence_policy: RuleResult.INDETERMINATE,
  conflicting_evidence_policy: RuleResult.INDETERMINATE,
  evaluation: { metric: 'assertion_count', pass_at_least: 1, fail_at_most: 0 },
  severity: 'error',
  status: 'active',
};

interface AnalysisOptions {
  completeness?: Completeness;
  testType?: TestType;
  value?: number;
  coverage?: CollectionStatus;
  location?: EvidenceLocation;
}

function analysis(status: AnalysisStatus, options: AnalysisOptions = {}): AnalysisOutput {
  const record: EvidenceRecord = {
    type: 'assertion_count',
    value: options.value ?? 1,
    availability: Availability.KNOWN,
    provenance: Provenance.DIRECT,
    source: 'test-adapter',
    collector_version: '0.0.0',
    scope: 'test-body',
    coverage: {
      status: options.coverage ?? CollectionStatus.COMPLETE,
      supported_frameworks: ['jest', 'vitest', 'mocha'],
      supported_assertion_forms: ['expect-to-be'],
    },
  };
  if (options.location !== undefined) {
    record.location = options.location;
  }
  return {
    subject: { id: 's', name: 'sample', file: 'sample.test.ts', language: 'typescript' },
    analysis: {
      status,
      completeness:
        options.completeness ?? (status === AnalysisStatus.FAILED ? Completeness.INCOMPLETE : Completeness.COMPLETE),
      scope: 'test-body',
      test_type: { value: options.testType ?? TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: { assertion_count: record },
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

const PRODUCT_VERSION = '2.13.1';

/** The full log the CLI would emit, parsed. */
function sarif(output: AnalysisOutput, rule: RuleMetadata = RULE): Record<string, any> {
  return JSON.parse(
    toSarif(output, evaluateRule(rule, output), rule, PRODUCT_VERSION, evaluateTests(rule, output)),
  ) as Record<string, any>;
}

/** The first result of the single run. */
function result(output: AnalysisOutput, rule: RuleMetadata = RULE): Record<string, any> {
  return sarif(output, rule).runs[0].results[0];
}

describe('toSarif — envelope', () => {
  it('emits the SARIF 2.1.0 schema URI and version', () => {
    const log = sarif(analysis(AnalysisStatus.SUCCESS));
    expect(log.$schema).toBe(SARIF_SCHEMA_URI);
    expect(log.version).toBe(SARIF_VERSION);
    expect(log.version).toBe('2.1.0');
  });

  it('names the tool driver CheckTest with the product version', () => {
    const driver = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver;
    expect(driver.name).toBe(SARIF_TOOL_NAME);
    expect(driver.name).toBe('CheckTest');
    expect(driver.version).toBe(PRODUCT_VERSION);
  });

  it('declares the rule with id and short description', () => {
    const rules = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules;
    expect(rules).toEqual([
      {
        id: RULE.id,
        shortDescription: { text: RULE.name },
        fullDescription: { text: RULE.description },
        properties: { severity: 'error', category: 'integrity', status: 'active' },
      },
    ]);
  });

  it('defaults evaluations to a single subject-level scope (legacy envelope)', () => {
    const output = analysis(AnalysisStatus.SUCCESS);
    const log = JSON.parse(toSarif(output, evaluateRule(RULE, output), RULE, PRODUCT_VERSION)) as Record<string, any>;
    // Same absent-vs-empty fallback as toJson (shared evaluationScopes).
    expect(log.runs[0].results).toHaveLength(1);
    expect(log.runs[0].results[0].properties.result).toBe(RuleResult.PASS);
  });
});

describe('toSarif — result mapping (level from RESULT only)', () => {
  it('PASS → level none, properties.result PASS', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS, { value: 1 }));
    expect(r.ruleId).toBe(RULE.id);
    expect(r.level).toBe('none');
    expect(r.properties.result).toBe(RuleResult.PASS);
    expect(r.message.text).toContain('assertion_count=1');
  });

  it('FAIL → level warning, properties.result FAIL', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS, { value: 0 }));
    expect(r.level).toBe('warning');
    expect(r.properties.result).toBe(RuleResult.FAIL);
  });

  it('INDETERMINATE → level note, properties.result INDETERMINATE', () => {
    // PARTIAL coverage is below the rule's COMPLETE minimum → step 4 INDETERMINATE.
    const r = result(analysis(AnalysisStatus.SUCCESS, { coverage: CollectionStatus.PARTIAL }));
    expect(r.level).toBe('note');
    expect(r.properties.result).toBe(RuleResult.INDETERMINATE);
  });

  it('N/A → level none, properties.result N/A', () => {
    // Concrete type outside applies_to → applicability N/A (step 2).
    const r = result(analysis(AnalysisStatus.SUCCESS, { testType: TestType.COMPONENT }));
    expect(r.level).toBe('none');
    expect(r.properties.result).toBe(RuleResult.N_A);
  });

  it('is a documented, total table over every RuleResult (valid SARIF levels only)', () => {
    expect(SARIF_LEVEL_BY_RESULT).toEqual({
      [RuleResult.FAIL]: 'warning',
      [RuleResult.INDETERMINATE]: 'note',
      [RuleResult.PASS]: 'none',
      [RuleResult.N_A]: 'none',
    });
    // Every mapped level is in the SARIF 2.1.0 enum — never 'info'.
    const valid = ['none', 'note', 'warning', 'error'];
    for (const level of Object.values(SARIF_LEVEL_BY_RESULT)) {
      expect(valid).toContain(level);
    }
  });
});

describe('toSarif — severity is not conflated with result', () => {
  it('a rule of severity "error" that FAILs maps to level "warning", keeping severity separate', () => {
    const log = sarif(analysis(AnalysisStatus.SUCCESS, { value: 0 }));
    const r = log.runs[0].results[0];
    // The rule declares severity error…
    expect(log.runs[0].tool.driver.rules[0].properties.severity).toBe('error');
    // …but the result level comes from the RuleResult, NOT the severity.
    expect(r.level).toBe('warning');
    expect(r.properties.result).toBe('FAIL');
  });
});

describe('toSarif — locations', () => {
  it('emits physicalLocation with file uri and region startLine when the finding has one', () => {
    const location = { file: 'sample.test.ts', line: 7, column: 3 };
    const r = result(analysis(AnalysisStatus.SUCCESS, { location }));
    expect(r.locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: 'sample.test.ts' },
          region: { startLine: 7, startColumn: 3 },
        },
      },
    ]);
  });

  it('omits startColumn when the finding location has no column (never a fabricated 0)', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS, { location: { file: 'sample.test.ts', line: 5 } }));
    expect(r.locations[0].physicalLocation.region).toEqual({ startLine: 5 });
    expect(r.locations[0].physicalLocation.region).not.toHaveProperty('startColumn');
    expect(JSON.stringify(r.locations[0])).not.toContain('startColumn');
  });

  it('a real collector result carries NO startColumn today (no producer emits column — documented gap)', () => {
    const root = join(__dirname, '..', 'fixtures', 'ct-int-001');
    const file = join(root, 'case-24-vitest-standard', 'sample.test.ts');
    const output = collectAnalysis(file, TestType.UNIT);
    const log = JSON.parse(
      toSarif(output, evaluateRule(CT_INT_001, output), CT_INT_001, PRODUCT_VERSION, evaluateTests(CT_INT_001, output)),
    ) as Record<string, any>;
    for (const r of log.runs[0].results) {
      for (const loc of r.locations ?? []) {
        expect(loc.physicalLocation.region).not.toHaveProperty('startColumn');
      }
    }
    expect(JSON.stringify(log)).not.toContain('startColumn');
  });

  it('emits NO locations key when the finding has none (never fabricated)', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS));
    expect(r).not.toHaveProperty('locations');
  });
});

describe('toSarif — test identity (F8: SARIF loses test identity)', () => {
  /**
   * One declaration's scope, carrying the NEW test-id format
   * `<file>#<declaration>@<line>:<index>` (docs/limitations.md §26).
   */
  function testScope(
    id: string,
    name: string,
    line: number,
    value: number,
    location?: EvidenceLocation,
  ): TestScopeResult {
    const base = analysis(AnalysisStatus.SUCCESS);
    const record = { ...base.evidence.assertion_count, value };
    if (location !== undefined) {
      record.location = location;
    }
    return {
      test: { id, name, line, declaration: 'it' },
      analysis: base.analysis,
      evidence: { ...base.evidence, assertion_count: record },
      declaration_gap: null,
    };
  }

  /** Two declarations in one file, each with the new-format id. */
  function perTestAnalysis(
    ids: readonly string[] = ['sample.test.ts#it@2:0', 'sample.test.ts#it@5:0'],
  ): AnalysisOutput {
    return {
      ...analysis(AnalysisStatus.SUCCESS),
      tests: [testScope(ids[0], 'has an assertion', 2, 1), testScope(ids[1], 'has none', 5, 0)],
    };
  }

  it('carries the test id in result.properties.testId', () => {
    const r = result(perTestAnalysis());
    expect(r.properties.testId).toBe('sample.test.ts#it@2:0');
    // The new format round-trips: the per-line index survives.
    expect(r.properties.testId).toMatch(/#it@2:0$/);
  });

  it('gives EVERY per-test result its own testId', () => {
    const log = sarif(perTestAnalysis());
    expect(log.runs[0].results.map((r: any) => r.properties.testId)).toEqual([
      'sample.test.ts#it@2:0',
      'sample.test.ts#it@5:0',
    ]);
  });

  it('maps the location FROM THE ID: uri = file, region.startLine = line', () => {
    const r = result(perTestAnalysis());
    expect(r.locations).toEqual([
      {
        physicalLocation: {
          artifactLocation: { uri: 'sample.test.ts' },
          region: { startLine: 2 },
        },
      },
    ]);
  });

  it('leaves a subject-level result free of testId and of an id-derived location', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS, { location: { file: 'sample.test.ts', line: 7 } }));
    expect(r.properties.testId).toBeUndefined();
    expect(r.locations[0].physicalLocation.region).toEqual({ startLine: 7 });
  });

  it('falls back to the finding location when the id carries no file:line (never fabricated)', () => {
    const output = {
      ...analysis(AnalysisStatus.SUCCESS),
      tests: [testScope('sample.test.ts#it@2', 'legacy id', 2, 1, { file: 'sample.test.ts', line: 9 })],
    };
    const r = result(output);
    expect(r.properties.testId).toBe('sample.test.ts#it@2');
    expect(r.locations[0].physicalLocation.artifactLocation.uri).toBe('sample.test.ts');
    expect(r.locations[0].physicalLocation.region).toEqual({ startLine: 9 });
  });

  it('round-trips the REAL collector id (case-24): the id and the location agree', () => {
    const root = join(__dirname, '..', 'fixtures', 'ct-int-001');
    const file = join(root, 'case-24-vitest-standard', 'sample.test.ts');
    const output = collectAnalysis(file, TestType.UNIT);
    const log = JSON.parse(
      toSarif(output, evaluateRule(CT_INT_001, output), CT_INT_001, PRODUCT_VERSION, evaluateTests(CT_INT_001, output)),
    ) as Record<string, any>;
    const r = log.runs[0].results[0];
    // The collector's new format reaches the SARIF result verbatim.
    expect(r.properties.testId).toBe(output.tests![0].test.id);
    expect(r.properties.testId).toMatch(/#it@4:0$/);
    // The location comes from that same id: file + declaration line.
    expect(r.locations[0].physicalLocation.artifactLocation.uri).toBe(file);
    expect(r.locations[0].physicalLocation.region.startLine).toBe(output.tests![0].test.line);
  });
});

describe('toSarif — determinism', () => {
  it('two runs on identical input are byte-identical', () => {
    const output = analysis(AnalysisStatus.SUCCESS, { location: { file: 'sample.test.ts', line: 5 } });
    const rule = RULE;
    const first = toSarif(output, evaluateRule(rule, output), rule, PRODUCT_VERSION, evaluateTests(rule, output));
    const second = toSarif(output, evaluateRule(rule, output), rule, PRODUCT_VERSION, evaluateTests(rule, output));
    expect(second).toBe(first);
  });
});

describe('toSarif — diagnostics are not rule findings', () => {
  it('a FAILED analysis yields an empty results[] and records the state on the run', () => {
    const log = sarif(analysis(AnalysisStatus.FAILED));
    expect(log.runs[0].results).toEqual([]);
    expect(log.runs[0].properties.analysisStatus).toBe(AnalysisStatus.FAILED);
    expect(log.runs[0].properties.evaluationStatus).toBe('FAILED');
  });

  it('an UNSUPPORTED analysis keeps its INDETERMINATE rule finding AND records the state on the run', () => {
    const log = sarif(analysis(AnalysisStatus.UNSUPPORTED));
    expect(log.runs[0].properties.analysisStatus).toBe(AnalysisStatus.UNSUPPORTED);
    // The INDETERMINATE here is a genuine rule verdict, not a stand-in diagnostic.
    expect(log.runs[0].results).toHaveLength(1);
    expect(log.runs[0].results[0].properties.result).toBe(RuleResult.INDETERMINATE);
  });
});

describe('toSarif — full JSON-schema validation (ajv + SARIF 2.1.0 schema)', () => {
  // Vendored official SARIF 2.1.0 schema (fetched from json.schemastore.org,
  // matching the $schema URI the reporter emits) — real draft-07 validation.
  const sarifSchema = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'sarif-2.1.0.schema.json'), 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false, logger: false });
  const validateSarif = ajv.compile(sarifSchema);

  /** Empty array = zero violations; otherwise one readable line per ajv error. */
  function violations(log: unknown): string[] {
    if (validateSarif(log)) {
      return [];
    }
    return (validateSarif.errors ?? []).map((e) => `${e.instancePath || '/'}: ${e.message}`);
  }

  it.each(['case-24', 'case-25', 'case-26', 'k15-fail'])(
    'golden %s.sarif.json validates with zero violations',
    (name) => {
      const golden = JSON.parse(readFileSync(join(__dirname, 'fixtures', `${name}.sarif.json`), 'utf8'));
      expect(violations(golden)).toEqual([]);
    },
  );

  it('a PASS log validates with zero violations', () => {
    const log = sarif(analysis(AnalysisStatus.SUCCESS, { location: { file: 'sample.test.ts', line: 2 } }));
    expect(violations(log)).toEqual([]);
  });

  it('a FAILED log (empty results) validates with zero violations', () => {
    expect(violations(sarif(analysis(AnalysisStatus.FAILED)))).toEqual([]);
  });

  it('the validator is live: a schema-broken log reports violations (negative control)', () => {
    const broken = sarif(analysis(AnalysisStatus.SUCCESS));
    broken.runs[0].results[0].level = 'info'; // not in the SARIF 2.1.0 level enum
    expect(violations(broken).length).toBeGreaterThan(0);
  });
});

describe('toSarif — representative golden (case-24, real collector pipeline)', () => {
  it('matches the committed byte-exact SARIF golden', () => {
    const root = join(__dirname, '..', 'fixtures', 'ct-int-001');
    const file = join(root, 'case-24-vitest-standard', 'sample.test.ts');
    const output = collectAnalysis(file, TestType.UNIT);
    // The collector stamps the absolute input path into the location uri; the
    // golden normalizes the fixture root to a token so it stays machine-portable.
    const actual = toSarif(
      output,
      evaluateRule(CT_INT_001, output),
      CT_INT_001,
      PRODUCT_VERSION,
      evaluateTests(CT_INT_001, output),
    )
      .split(root)
      .join('<fixture-root>');
    const golden = readFileSync(join(__dirname, 'fixtures', 'case-24.sarif.json'), 'utf8');
    expect(actual).toBe(golden);
  });
});

describe('toSarif — rule lifecycle status (plan 5.6)', () => {
  /** A DEPRECATED rule: it names the version it was deprecated in (D7). */
  const DEPRECATED_RULE: RuleMetadata = {
    ...RULE,
    id: 'CT-TEST-001',
    status: 'deprecated',
    deprecatedSince: '1.11.0',
  };

  it('emits the lifecycle status on the rule descriptor', () => {
    const properties = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules[0].properties;
    expect(properties.status).toBe('active');
    // Never an empty string, never absent.
    expect(properties.status).not.toBe('');
    expect(properties.status).toBeTruthy();
  });

  it('reports a DEPRECATED rule as deprecated and keeps its deprecatedSince', () => {
    const properties = sarif(analysis(AnalysisStatus.SUCCESS), DEPRECATED_RULE).runs[0].tool.driver.rules[0].properties;
    expect(properties.status).toBe('deprecated');
    expect(properties.deprecatedSince).toBe('1.11.0');
  });

  it('omits deprecatedSince for a rule that declares none (never an empty string)', () => {
    const properties = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules[0].properties;
    expect(properties.deprecatedSince).toBeUndefined();
  });
});

describe('toSarif — rule self-contained fields (plan 6.3)', () => {
  const DOCUMENTED_RULE: RuleMetadata = {
    ...RULE,
    id: 'CT-TEST-002',
    rationale: 'WHY the rule exists.',
    limitations: 'What the verdict does NOT establish.',
    docsUrl: 'https://example.invalid/rules/CT-TEST-002',
  };

  it('emits fullDescription.text from rule.description', () => {
    const rule = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules[0];
    expect(rule.fullDescription).toEqual({ text: RULE.description });
  });

  it('emits rationale/limitations/docsUrl on properties when present', () => {
    const rule = sarif(analysis(AnalysisStatus.SUCCESS), DOCUMENTED_RULE).runs[0].tool.driver.rules[0];
    expect(rule.fullDescription.text).toBe(DOCUMENTED_RULE.description);
    expect(rule.properties.rationale).toBe(DOCUMENTED_RULE.rationale);
    expect(rule.properties.limitations).toBe(DOCUMENTED_RULE.limitations);
    expect(rule.properties.docsUrl).toBe(DOCUMENTED_RULE.docsUrl);
  });

  it('omits rationale/limitations/docsUrl when absent (never an empty string)', () => {
    const rule = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules[0];
    expect(rule.properties.rationale).toBeUndefined();
    expect(rule.properties.limitations).toBeUndefined();
    expect(rule.properties.docsUrl).toBeUndefined();
  });
});

/**
 * Contract schema tests (plan 6.5) — pin that every rule descriptor and
 * every result in the SARIF report carries the documented field set.
 */
describe('toSarif — self-contained field contract (plan 6.5)', () => {
  const FULLY_DOCUMENTED_RULE: RuleMetadata = {
    ...RULE,
    id: 'CT-TEST-DOC',
    rationale: 'WHY this rule exists.',
    limitations: 'What this verdict does NOT establish.',
    docsUrl: 'https://example.invalid/rules/CT-TEST-DOC',
  };

  it('a fully-documented rule descriptor has id, name (shortDescription), fullDescription, properties.{rationale,limitations,docsUrl,status} (a)', () => {
    const rule = sarif(analysis(AnalysisStatus.SUCCESS), FULLY_DOCUMENTED_RULE).runs[0].tool.driver.rules[0];

    // Required keys (always present)
    expect(rule).toHaveProperty('id');
    expect(rule).toHaveProperty('shortDescription');
    expect(rule).toHaveProperty('fullDescription');
    expect(rule).toHaveProperty('properties');

    // shortDescription.text carries the rule's name (SARIF shape: name → shortDescription)
    expect(rule.shortDescription).toHaveProperty('text');
    expect(rule.shortDescription.text).toBe(FULLY_DOCUMENTED_RULE.name);

    // fullDescription.text is rule.description
    expect(rule.fullDescription).toHaveProperty('text');
    expect(rule.fullDescription.text).toBe(FULLY_DOCUMENTED_RULE.description);

    // Optional properties present-when-present (declared by FULLY_DOCUMENTED_RULE)
    expect(rule.properties).toHaveProperty('rationale');
    expect(rule.properties).toHaveProperty('limitations');
    expect(rule.properties).toHaveProperty('docsUrl');
    expect(rule.properties).toHaveProperty('status');
    expect(rule.properties.rationale).toBe(FULLY_DOCUMENTED_RULE.rationale);
    expect(rule.properties.limitations).toBe(FULLY_DOCUMENTED_RULE.limitations);
    expect(rule.properties.docsUrl).toBe(FULLY_DOCUMENTED_RULE.docsUrl);
    expect(rule.properties.status).toBe(RULE.status);
  });

  it('a minimal rule descriptor has id, shortDescription, fullDescription, properties.{severity,category,status} — optional keys absent-by-design (b)', () => {
    const rule = sarif(analysis(AnalysisStatus.SUCCESS)).runs[0].tool.driver.rules[0];

    // Required keys (always present)
    expect(rule).toHaveProperty('id');
    expect(rule).toHaveProperty('shortDescription');
    expect(rule.shortDescription).toHaveProperty('text');
    expect(rule).toHaveProperty('fullDescription');
    expect(rule.fullDescription).toHaveProperty('text');
    expect(rule).toHaveProperty('properties');
    expect(rule.properties).toHaveProperty('severity');
    expect(rule.properties).toHaveProperty('category');
    expect(rule.properties).toHaveProperty('status');

    // Optional metadata absent-by-design (RULE declares no rationale/limitations/docsUrl)
    expect(rule.properties).not.toHaveProperty('rationale');
    expect(rule.properties).not.toHaveProperty('limitations');
    expect(rule.properties).not.toHaveProperty('docsUrl');
    expect(rule.properties).not.toHaveProperty('deprecatedSince');
  });

  it('a per-test result carries properties.testId when finding.testId present (camelCase)', () => {
    const id = 'sample.test.ts#it@2:0';
    const scope: TestScopeResult = {
      test: { id, name: 'has an assertion', line: 2, declaration: 'it' },
      analysis: analysis(AnalysisStatus.SUCCESS).analysis,
      evidence: { assertion_count: { ...analysis(AnalysisStatus.SUCCESS).evidence.assertion_count, value: 1 } },
      declaration_gap: null,
    };
    const output: AnalysisOutput = {
      ...analysis(AnalysisStatus.SUCCESS),
      tests: [scope],
    };
    const r = result(output);
    expect(r.properties).toHaveProperty('testId');
    expect(r.properties.testId).toBe(id);
  });

  it('a subject-level result has properties.result but NO testId (absent-by-design)', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS));
    expect(r).toHaveProperty('properties');
    expect(r.properties).toHaveProperty('result');
    expect(r.properties).not.toHaveProperty('testId');
  });

  it('every result carries ruleId, level, message.text, properties.result (minimum contract)', () => {
    const r = result(analysis(AnalysisStatus.SUCCESS));
    expect(r).toHaveProperty('ruleId');
    expect(r).toHaveProperty('level');
    expect(r).toHaveProperty('message');
    expect(r.message).toHaveProperty('text');
    expect(r).toHaveProperty('properties');
    expect(r.properties).toHaveProperty('result');
  });
});

describe('toSarif — evidenceStrength exposure golden (case-26, real pipeline)', () => {
  // docs/limitations.md §24.4 location 3: strength rides on result properties.
  // Same fixture as the JSON golden: one EXECUTION_ESTABLISHED result (PASS)
  // and one SYNTAX_OBSERVED result (INDETERMINATE). runAnalysis (src/cli.ts:719)
  // is the CLI's own composition, so the golden matches CLI stdout byte-for-byte
  // modulo the fixture-root normalization — the same convention as case-24.
  const root = join(__dirname, '..', 'fixtures', 'int003-probes');
  const file = join(root, 'probe-mixed.test.ts');

  // The composed built-in application registers CT-INT-001 (WP-02 task 7).
  function sarifReport(): string {
    return runAnalysis({ test: file, type: TestType.UNIT, rules: ['CT-INT-001'], format: 'sarif' })
      .report.split(root)
      .join('<fixture-root>');
  }

  it('matches the committed byte-exact SARIF golden', () => {
    const golden = readFileSync(join(__dirname, 'fixtures', 'case-26.sarif.json'), 'utf8');
    expect(sarifReport()).toBe(golden);
  });

  it('carries BOTH strengths on result properties (§24.4 location 3)', () => {
    const log = JSON.parse(sarifReport()) as Record<string, any>;
    expect(log.runs[0].results.map((r: any) => r.properties.evidenceStrength)).toEqual([
      EvidenceStrength.EXECUTION_ESTABLISHED,
      EvidenceStrength.SYNTAX_OBSERVED,
    ]);
  });
});

describe('toSarifRuns — additive multi-rule runs[] (P3-25)', () => {
  const case24Root = join(__dirname, '..', 'fixtures', 'ct-int-001');
  const case24File = join(case24Root, 'case-24-vitest-standard', 'sample.test.ts');

  it('single-rule toSarifRuns is byte-identical to toSarif (defaults unchanged)', () => {
    const output = analysis(AnalysisStatus.SUCCESS);
    const single = toSarifRuns(
      output,
      [{ rule: RULE, evaluation: evaluateRule(RULE, output), evaluations: evaluateTests(RULE, output) }],
      PRODUCT_VERSION,
    );
    const legacy = toSarif(output, evaluateRule(RULE, output), RULE, PRODUCT_VERSION, evaluateTests(RULE, output));
    expect(single).toBe(legacy);
  });

  it('two rules emit two runs in named order, each with its own driver rule descriptor and results', () => {
    const ruleB: RuleMetadata = { ...RULE, id: 'CT-TEST-003', name: 'second-reporter-rule' };
    const output = analysis(AnalysisStatus.SUCCESS, { value: 1 });
    const log = JSON.parse(
      toSarifRuns(
        output,
        [
          { rule: RULE, evaluation: evaluateRule(RULE, output), evaluations: evaluateTests(RULE, output) },
          { rule: ruleB, evaluation: evaluateRule(ruleB, output), evaluations: evaluateTests(ruleB, output) },
        ],
        PRODUCT_VERSION,
      ),
    ) as Record<string, any>;
    expect(log.runs).toHaveLength(2);
    expect(log.runs.map((r: any) => r.tool.driver.rules[0].id)).toEqual([RULE.id, ruleB.id]);
    expect(log.runs.map((r: any) => r.results[0].ruleId)).toEqual([RULE.id, ruleB.id]);
    // Same analysis-level diagnostics on every run.
    expect(log.runs[1].properties.analysisStatus).toBe(AnalysisStatus.SUCCESS);
  });

  it('a multi-rule log validates against the SARIF 2.1.0 schema with zero violations', () => {
    const sarifSchema = JSON.parse(readFileSync(join(__dirname, 'fixtures', 'sarif-2.1.0.schema.json'), 'utf8'));
    const validate = new Ajv({ allErrors: true, strict: false, logger: false }).compile(sarifSchema);
    const output = analysis(AnalysisStatus.SUCCESS, { value: 1 });
    const ruleB: RuleMetadata = { ...RULE, id: 'CT-TEST-003', name: 'second-reporter-rule' };
    const log = JSON.parse(
      toSarifRuns(
        output,
        [
          { rule: RULE, evaluation: evaluateRule(RULE, output), evaluations: evaluateTests(RULE, output) },
          { rule: ruleB, evaluation: evaluateRule(ruleB, output), evaluations: evaluateTests(ruleB, output) },
        ],
        PRODUCT_VERSION,
      ),
    );
    expect(validate(log)).toBe(true);
    expect(validate.errors).toBeNull();
  });

  it('CLI --format sarif with two --rule flags emits one run per rule; single --rule stays the case-24 golden', () => {
    const single = runAnalysis({ test: case24File, type: TestType.UNIT, rules: ['CT-INT-001'], format: 'sarif' })
      .report.split(case24Root)
      .join('<fixture-root>');
    expect(single).toBe(readFileSync(join(__dirname, 'fixtures', 'case-24.sarif.json'), 'utf8'));

    const multi = runAnalysis({
      test: case24File,
      type: TestType.UNIT,
      rules: ['CT-INT-001', 'CT-INT-003'],
      format: 'sarif',
    }).report;
    const log = JSON.parse(multi.split(case24Root).join('<fixture-root>')) as Record<string, any>;
    expect(log.runs).toHaveLength(2);
    expect(log.runs.map((r: any) => r.tool.driver.rules[0].id)).toEqual(['CT-INT-001', 'CT-INT-003']);
    // First run is the exact single-rule run (additive: existing run unchanged).
    expect(JSON.stringify(log.runs[0], null, 2)).toBe(
      JSON.stringify((JSON.parse(single) as Record<string, any>).runs[0], null, 2),
    );
  });

  it('multi-rule output is deterministic (two runs byte-identical)', () => {
    const first = runAnalysis({
      test: case24File,
      type: TestType.UNIT,
      rules: ['CT-INT-001', 'CT-INT-003'],
      format: 'sarif',
    }).report;
    const second = runAnalysis({
      test: case24File,
      type: TestType.UNIT,
      rules: ['CT-INT-001', 'CT-INT-003'],
      format: 'sarif',
    }).report;
    expect(second).toBe(first);
  });
});
