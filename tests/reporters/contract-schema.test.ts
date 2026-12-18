/**
 * Reporting contract schema tests (WP4, extended P2.5).
 *
 * The published schema describes the SHIPPED schemaVersion 0.6 wire shape. These
 * tests prove that the existing golden reports validate unchanged, the
 * representative shapes (legacy fallback, deprecated rule, file-level mutation)
 * validate, the JSON-only no-adapter envelope validates against its own $def
 * while remaining distinguishable from a normal report, and the P2.4/P2.5
 * provenance and finding-identity keys are declared optional additive keys
 * (ADR-051/ADR-052). Unknown-key tolerance is asserted explicitly (ADR-042).
 *
 * `ajv` is present transitively through the Jest/Stryker toolchain; this test
 * deliberately does not add a dependency.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv2020, { type AnySchemaObject } from 'ajv/dist/2020';

type Validator = ((data: unknown) => boolean) & { errors?: unknown };

const SCHEMA_ID = 'https://checktest.dev/schemas/checktest-report.schema.json';
const SCHEMA = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'schemas', 'checktest-report.schema.json'), 'utf8'),
) as AnySchemaObject;

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(SCHEMA);

function validator(ref: string): Validator {
  const validate = ajv.getSchema(ref);
  if (validate === undefined) {
    throw new Error(`schema not found: ${ref}`);
  }
  return validate as unknown as Validator;
}

function expectValid(validate: Validator, value: unknown): void {
  const valid = validate(value);
  expect(valid ? null : validate.errors).toBeNull();
}

const validateReport = validator(SCHEMA_ID);
const validateNoAdapter = validator(`${SCHEMA_ID}#/$defs/noAdapterEnvelope`);

const FIXTURES = join(__dirname, 'fixtures');
const CONTRACT_FIXTURES = join(__dirname, 'contract-fixtures');

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

const GOLDENS = ['case-24', 'case-25', 'case-26', 'k15-fail'] as const;

describe('reporting contract schema — existing goldens', () => {
  for (const name of GOLDENS) {
    it(`${name}.json validates and its bytes are unchanged`, () => {
      const raw = readFileSync(join(FIXTURES, `${name}.json`), 'utf8');
      // Byte-identity guard: the on-disk fixture IS this parsed report
      // re-serialized, so the schema validates the bytes the reporter emits,
      // not a rewritten copy.
      expect(JSON.stringify(readJson(join(FIXTURES, `${name}.json`)), null, 2)).toBe(raw);
      expectValid(validateReport, JSON.parse(raw));
    });
  }
});

const REPRESENTATIVE = ['legacy-subject-level', 'deprecated-rule', 'mutation-file-level'] as const;

describe('reporting contract schema — representative shapes', () => {
  for (const name of REPRESENTATIVE) {
    it(`${name}.json validates`, () => {
      expectValid(validateReport, readJson(join(CONTRACT_FIXTURES, `${name}.json`)));
    });
  }
});

/** Mirrors the CLI envelope at src/cli.ts:686-701, field for field. */
const NO_ADAPTER_ENVELOPE = {
  kind: 'check',
  schemaVersion: '0.6',
  analysisStatus: 'UNSUPPORTED',
  evaluationStatus: 'FAILED',
  completeness: 'NOT_APPLICABLE',
  reasonCode: 'NO_ADAPTER_MATCHED',
  reason:
    "no adapter matched for sample.test.xyz; run 'checktest doctor --test sample.test.xyz' to inspect dispatch, or force an adapter with --adapter <id>",
  test: { file: 'sample.test.xyz' },
  ruleResults: [],
  testResults: [],
  summary: { total: 0, pass: 0, fail: 0, indeterminate: 0, not_applicable: 0, failed: 0 },
};

describe('reporting contract schema — no-adapter envelope', () => {
  it('validates against $defs.noAdapterEnvelope', () => {
    expectValid(validateNoAdapter, NO_ADAPTER_ENVELOPE);
  });

  it('is not a normal check report', () => {
    expect(validateReport(NO_ADAPTER_ENVELOPE)).toBe(false);
  });

  it('does not accept a normal report (its const fields do not hold)', () => {
    expect(validateNoAdapter(readJson(join(FIXTURES, 'case-24.json')))).toBe(false);
  });
});

describe('reporting contract schema — tolerance and required keys', () => {
  it('accepts unknown keys at every level (ADR-042 unknown-key tolerance)', () => {
    const report = readJson(join(FIXTURES, 'case-24.json')) as {
      futureEnvelopeField?: unknown;
      testResults: Array<Record<string, unknown>>;
      evidence: Record<string, Record<string, unknown>>;
    };
    report.futureEnvelopeField = { any: 'value' };
    report.testResults[0].futurePerTestField = true;
    report.evidence.assertion_count.futureEvidenceField = 42;
    expectValid(validateReport, report);
  });

  it('rejects a report missing a required envelope key', () => {
    const report = readJson(join(FIXTURES, 'case-24.json')) as Record<string, unknown>;
    delete report.summary;
    expect(validateReport(report)).toBe(false);
  });
});

describe('reporting contract schema — manifestFramework (DR-1)', () => {
  it('lists manifestFramework as an optional testSubject property', () => {
    const ts = (SCHEMA as { $defs: { testSubject: { properties: Record<string, unknown>; required: string[] } } }).$defs
      .testSubject;
    expect(Object.prototype.hasOwnProperty.call(ts.properties, 'manifestFramework')).toBe(true);
    expect(ts.required).not.toContain('manifestFramework');
  });

  it('accepts a subject carrying manifestFramework', () => {
    const report = JSON.parse(JSON.stringify(readJson(join(FIXTURES, 'case-24.json')))) as Record<string, unknown>;
    (report.test as Record<string, unknown>).manifestFramework = 'jest';
    expectValid(validateReport, report);
  });

  it('accepts a subject omitting manifestFramework', () => {
    const report = readJson(join(FIXTURES, 'case-24.json'));
    expectValid(validateReport, report);
  });
});

type SchemaDef = { properties: Record<string, unknown>; required: string[] };

function def(name: string): SchemaDef {
  const schema = SCHEMA as { $defs: Record<string, SchemaDef> };
  const found = schema.$defs[name];
  if (found === undefined) {
    throw new Error(`schema def not found: ${name}`);
  }
  return found;
}

function goldenReport(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(FIXTURES, 'case-24.json'), 'utf8')) as Record<string, unknown>;
}

describe('reporting contract schema — P2.5 provenance and finding identity declarations', () => {
  it('declares the new keys as optional properties (never required) at every level', () => {
    const root = SCHEMA as { properties: Record<string, unknown>; required: string[] };
    for (const key of ['repository', 'config']) {
      expect(Object.prototype.hasOwnProperty.call(root.properties, key)).toBe(true);
      expect(root.required).not.toContain(key);
    }
    expect(def('evidenceRecord').required).not.toContain('evidence_id');
    expect(def('evidenceRecord').required).not.toContain('origin');
    expect(Object.keys(def('evidenceRecord').properties)).toEqual(expect.arrayContaining(['evidence_id', 'origin']));
    expect(Object.keys(def('location').properties)).toEqual(expect.arrayContaining(['end_line', 'end_column']));
    expect(Object.keys(def('finding').properties)).toEqual(
      expect.arrayContaining(['evaluation', 'evidence_refs', 'finding_identity']),
    );
    expect(def('finding').required).not.toContain('evaluation');
    expect(def('finding').required).not.toContain('finding_identity');
    expect(Object.keys(def('testIdentity').properties)).toContain('test_case');
    expect(def('testIdentity').required).not.toContain('test_case');
  });

  it('keeps run_identity undeclared per ADR-047 and Binding Decision §3', () => {
    const root = SCHEMA as { properties: Record<string, unknown> };
    expect(Object.prototype.hasOwnProperty.call(root.properties, 'run_identity')).toBe(false);
  });

  it('declares the contract enums and dependent range keys', () => {
    const schema = SCHEMA as {
      $defs: Record<
        string,
        { enum?: string[]; dependentRequired?: Record<string, string[]>; properties?: Record<string, unknown> }
      >;
    };
    expect(schema.$defs.evidenceOrigin.enum).toEqual([
      'static_collector',
      'test_runner',
      'coverage_report',
      'mutation_report',
      'other',
    ]);
    expect(schema.$defs.findingIdentity.properties).toBeDefined();
    expect(schema.$defs.findingEvaluation.properties).toBeDefined();
    expect(schema.$defs.findingLimitation.properties).toBeDefined();
    expect(schema.$defs.location.dependentRequired).toEqual({
      end_line: ['end_column'],
      end_column: ['end_line'],
    });
  });

  it('accepts a report carrying the full optional provenance and identity fields', () => {
    const report = goldenReport();
    report.repository = { id: 'acme/sample', revision: 'abc123' };
    const evidence = report.evidence as Record<string, Record<string, unknown>>;
    const type = Object.keys(evidence)[0];
    evidence[type].location = {
      file: 'sample.test.ts',
      line: 5,
      column: 1,
      end_line: 5,
      end_column: 20,
    };
    const testResults = report.testResults as Array<{ test: Record<string, unknown> }>;
    testResults[0].test.test_case = 'case-two';
    const findings = report.ruleResults as Array<Record<string, unknown>>;
    const evaluation = findings[0].evaluation as Record<string, unknown>;
    evaluation.limitations = [
      {
        kind: 'partial',
        reason_code: 'COLLECTOR_PARTIAL_RESULT',
        detail: 'partial scan',
        evidence_ref: 'file:assertion_count',
      },
    ];
    findings[0].finding_identity = {
      finding_id: 'v1|CT-INT-001|sample.test.ts|vitest|it||adds%20two%20numbers|',
      status: 'resolved',
      basis: 'declaration',
      confidence: 'high',
      subject: {
        file: 'sample.test.ts',
        framework: 'vitest',
        kind: 'it',
        suite: ['math'],
        name: 'adds two numbers',
        test_case: 'case-two',
      },
    };
    expectValid(validateReport, report);
  });

  it('still accepts a pre-P2.4 report that omits every new optional field', () => {
    const report = goldenReport();
    delete report.repository;
    delete report.config;
    for (const record of Object.values(report.evidence as Record<string, Record<string, unknown>>)) {
      delete record.evidence_id;
      delete record.origin;
    }
    for (const finding of report.ruleResults as Array<Record<string, unknown>>) {
      delete finding.evaluation;
      delete finding.evidence_refs;
      delete finding.finding_identity;
    }
    for (const result of report.testResults as Array<{ test: Record<string, unknown> }>) {
      delete result.test.test_case;
    }
    expectValid(validateReport, report);
  });

  it('rejects a malformed config.fingerprint', () => {
    const report = goldenReport();
    report.config = { fingerprint: 'sha256:not-hex' };
    expect(validateReport(report)).toBe(false);
  });

  it('rejects a half-range location (end_line without end_column)', () => {
    const report = goldenReport();
    const evidence = report.evidence as Record<string, Record<string, unknown>>;
    const type = Object.keys(evidence)[0];
    evidence[type].location = { file: 'sample.test.ts', line: 5, end_line: 5 };
    expect(validateReport(report)).toBe(false);
  });

  it('rejects invalid finding_identity and evaluation enum values', () => {
    const badIdentity = goldenReport();
    (
      (badIdentity.ruleResults as Array<Record<string, unknown>>)[0].finding_identity as Record<string, unknown>
    ).status = 'guessed';
    expect(validateReport(badIdentity)).toBe(false);

    const badSufficiency = goldenReport();
    (
      (badSufficiency.ruleResults as Array<Record<string, unknown>>)[0].evaluation as Record<string, unknown>
    ).sufficiency = 'MAYBE';
    expect(validateReport(badSufficiency)).toBe(false);

    const badLimitation = goldenReport();
    (
      (badLimitation.ruleResults as Array<Record<string, unknown>>)[0].evaluation as Record<string, unknown>
    ).limitations = [{ kind: 'guessed' }];
    expect(validateReport(badLimitation)).toBe(false);

    const badOrigin = goldenReport();
    const evidence = badOrigin.evidence as Record<string, Record<string, unknown>>;
    evidence[Object.keys(evidence)[0]].origin = 'somewhere';
    expect(validateReport(badOrigin)).toBe(false);
  });
});
