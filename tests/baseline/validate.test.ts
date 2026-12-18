/**
 * Baseline v1 schema + validator unit tests (docs/baseline-contract.md §3,
 * §6.2; ADR-053). Pins:
 *   - the descriptive schema in schemas/baseline.schema.json accepts a valid
 *     projected baseline and rejects the same invalid shapes the validator
 *     rejects;
 *   - `validateBaselineText`/`validateBaselineDocument` accept a valid v1
 *     document (including unknown extra keys) and reject malformed JSON,
 *     non-object roots, missing fields, unsupported/missing/non-integer
 *     baselineFormatVersion, enum violations, identity inconsistencies,
 *     report-only fields, non-portable paths, secrets, and machine paths;
 *   - `assertValidBaselineText`/`assertValidBaselineDocument` throw a
 *     BaselineError with the collected errors.
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import Ajv2020, { type AnySchemaObject } from 'ajv/dist/2020';

import {
  BaselineError,
  assertValidBaselineDocument,
  assertValidBaselineText,
  validateBaselineDocument,
  validateBaselineText,
} from '../../src/baseline';
import { clone, CART_FILE, FIXED_FINGERPRINT, FIXED_TIMESTAMP, validBaseline } from './helpers';

const SCHEMA_ID = 'https://checktest.dev/schemas/baseline.schema.json';
const SCHEMA = JSON.parse(
  readFileSync(join(__dirname, '..', '..', 'schemas', 'baseline.schema.json'), 'utf8'),
) as AnySchemaObject;

const ajv = new Ajv2020({ allErrors: true, strict: false });
ajv.addSchema(SCHEMA);

type SchemaValidator = ((data: unknown) => boolean) & { errors?: unknown };

function schemaValidator(): SchemaValidator {
  const validate = ajv.getSchema(SCHEMA_ID);
  if (validate === undefined) throw new Error(`schema not found: ${SCHEMA_ID}`);
  return validate as unknown as SchemaValidator;
}

const validateSchema = schemaValidator();

/** A fresh, mutable valid baseline document. */
function validDoc(): Record<string, any> {
  return clone(validBaseline()) as unknown as Record<string, any>;
}

describe('baseline.schema.json — valid documents', () => {
  it('compiles and accepts the projected valid baseline', () => {
    const valid = validateSchema(validDoc());
    expect(valid ? null : validateSchema.errors).toBeNull();
    expect(validateBaselineDocument(validBaseline())).toEqual([]);
  });

  it('accepts unknown extra keys at top level, in findings, limitations, and evidence (additionalProperties)', () => {
    const doc = validDoc();
    doc.futureKey = { anything: true };
    doc.findings[0].futureFindingKey = 'x';
    doc.findings[0].evaluation.limitations = [{ kind: 'missing', futureKey: 1 }];
    doc.findings[0].evidence[0].futureEvidenceKey = 'y';
    doc.limitations = [{ kind: 'stale', futureKey: 2 }];

    const valid = validateSchema(doc);
    expect(valid ? null : validateSchema.errors).toBeNull();
    expect(validateBaselineDocument(doc)).toEqual([]);
  });

  it('accepts the contract §3.4 illustrative shape (empty findings, empty limitations)', () => {
    const doc = validDoc();
    doc.findings = [];
    doc.limitations = [];
    expect(validateBaselineDocument(doc)).toEqual([]);
    expect(validateSchema(doc) ? null : validateSchema.errors).toBeNull();
  });

  it('accepts an ambiguous identity only when finding_id is absent', () => {
    const doc = validDoc();
    delete doc.findings[0].finding_identity.finding_id;
    doc.findings[0].finding_identity.status = 'ambiguous';
    expect(validateBaselineDocument(doc)).toEqual([]);
    expect(validateSchema(doc) ? null : validateSchema.errors).toBeNull();
  });
});

describe('baseline validator — rejection cases', () => {
  const reject = (doc: unknown, expectedFragment: string): void => {
    const errors = validateBaselineDocument(doc);
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.join('\n')).toContain(expectedFragment);
  };

  it('rejects malformed JSON text and non-object roots', () => {
    expect(validateBaselineText('{not json')).toEqual([expect.stringContaining('malformed JSON')]);
    expect(validateBaselineDocument(null)).toEqual(['baseline must be a JSON object']);
    expect(validateBaselineDocument([])).toEqual(['baseline must be a JSON object']);
    expect(validateBaselineDocument('text')).toEqual(['baseline must be a JSON object']);
    expect(validateSchema({})).toBe(false);
  });

  it('rejects a missing, non-integer, or unsupported baselineFormatVersion', () => {
    const missing = validDoc();
    delete missing.baselineFormatVersion;
    expect(validateBaselineDocument(missing)).toEqual(["'baselineFormatVersion' is required"]);
    expect(validateSchema(missing)).toBe(false);

    reject({ ...validDoc(), baselineFormatVersion: 2 }, 'unsupported baselineFormatVersion 2');
    expect(validateSchema({ ...validDoc(), baselineFormatVersion: 2 })).toBe(false);

    reject({ ...validDoc(), baselineFormatVersion: 1.5 }, 'unsupported baselineFormatVersion 1.5');
    reject({ ...validDoc(), baselineFormatVersion: '1' }, 'unsupported baselineFormatVersion "1"');
  });

  it('rejects each missing required top-level field', () => {
    const required = [
      'baselineFormatVersion',
      'checktestVersion',
      'schemaVersion',
      'repository',
      'timestamp',
      'config',
      'rules',
      'adapters',
      'scope',
      'completeness',
      'limitations',
      'findings',
    ];
    for (const field of required) {
      const doc = validDoc();
      delete doc[field];
      const errors = validateBaselineDocument(doc);
      expect(errors.length).toBeGreaterThan(0);
      expect(validateSchema(doc)).toBe(false);
    }
  });

  it('rejects a bad timestamp, checktestVersion, schemaVersion, or config fingerprint', () => {
    reject({ ...validDoc(), timestamp: '2026-12-17 12:00:00' }, 'timestamp');
    reject({ ...validDoc(), timestamp: '2026-13-45T99:99:99.999Z' }, 'timestamp is not a valid date');
    reject({ ...validDoc(), checktestVersion: 'v2' }, 'checktestVersion');
    reject({ ...validDoc(), schemaVersion: '0' }, 'schemaVersion');
    reject({ ...validDoc(), config: { fingerprint: 'md5:abc' } }, 'config.fingerprint');
    expect(validateSchema({ ...validDoc(), config: { fingerprint: 'md5:abc' } })).toBe(false);
  });

  it('rejects enum violations across rules, findings, evidence, scope, and evaluation', () => {
    const badStatus = validDoc();
    badStatus.rules[0].status = 'retired';
    reject(badStatus, 'rules[0].status');

    const badOutcome = validDoc();
    badOutcome.findings[0].outcome = 'BROKEN';
    reject(badOutcome, 'findings[0].outcome');
    expect(validateSchema(badOutcome)).toBe(false);

    const badAvailability = validDoc();
    badAvailability.findings[0].evidence[0].availability = 'MAYBE';
    reject(badAvailability, 'availability');

    const badProvenance = validDoc();
    badProvenance.findings[0].evidence[0].provenance = 'GUESSED';
    reject(badProvenance, 'provenance');

    const badCapability = validDoc();
    badCapability.scope.capabilities.assertion_forms = 'SOMETIMES';
    reject(badCapability, 'scope.capabilities.assertion_forms');

    const badApplicability = validDoc();
    badApplicability.findings[0].evaluation.applicability = 'MAYBE';
    reject(badApplicability, 'evaluation.applicability');

    const badCompleteness = validDoc();
    badCompleteness.completeness = 'PARTIAL';
    reject(badCompleteness, 'completeness');

    const badRuleVersion = validDoc();
    badRuleVersion.rules[0].version = '1.0.0';
    reject(badRuleVersion, 'rules[0].version');
    reject(badRuleVersion, 'invalid format');
    expect(validateSchema(badRuleVersion)).toBe(false);

    const badReasonCode = validDoc();
    badReasonCode.findings[0].evaluation.reason_code = 'lower_case';
    reject(badReasonCode, 'evaluation.reason_code');
  });

  it('rejects finding_identity inconsistencies: resolved without finding_id, ambiguous with finding_id', () => {
    const resolvedNoId = validDoc();
    delete resolvedNoId.findings[0].finding_identity.finding_id;
    reject(resolvedNoId, "finding_id is required when status is 'resolved'");
    expect(validateSchema(resolvedNoId)).toBe(false);

    const ambiguousWithId = validDoc();
    ambiguousWithId.findings[0].finding_identity.status = 'ambiguous';
    reject(ambiguousWithId, "finding_id must be absent when status is 'ambiguous'");
    expect(validateSchema(ambiguousWithId)).toBe(false);
  });

  it('rejects report-only fields the baseline deliberately does not store', () => {
    const withTestId = validDoc();
    withTestId.findings[0].test_id = 'tests/unit/cart.test.ts#it@12:0';
    reject(withTestId, 'findings[0].test_id is not stored in a baseline');
    expect(validateSchema(withTestId)).toBe(false);

    for (const key of ['location', 'line', 'reason']) {
      const doc = validDoc();
      doc.findings[0][key] = 'x';
      reject(doc, `findings[0].${key} is not stored in a baseline`);
      expect(validateSchema(doc)).toBe(false);
    }

    const withEvidenceValue = validDoc();
    withEvidenceValue.findings[0].evidence[0].value = 2;
    reject(withEvidenceValue, 'findings[0].evidence[0].value is not stored in a baseline');
    expect(validateSchema(withEvidenceValue)).toBe(false);

    const withLimitationRef = validDoc();
    withLimitationRef.limitations = [{ kind: 'missing', evidence_ref: 'x' }];
    reject(withLimitationRef, 'limitations[0].evidence_ref is not stored in a baseline');
    expect(validateSchema(withLimitationRef)).toBe(false);
  });

  it('rejects non-portable paths: absolute, parent traversal, backslash, drive letter, empty segment', () => {
    for (const bad of [
      '/Users/someone/repo/tests/a.test.ts',
      'tests/../../etc/passwd',
      'tests\\unit\\a.test.ts',
      'C:/repo/tests/a.test.ts',
      'tests//a.test.ts',
    ]) {
      const doc = validDoc();
      doc.scope.files = [bad];
      reject(doc, 'scope.files[0]');
    }
    const subjectAbs = validDoc();
    subjectAbs.findings[0].finding_identity.subject.file = '/abs/tests/a.test.ts';
    reject(subjectAbs, 'findings[0].finding_identity.subject.file');

    const evidenceAbs = validDoc();
    evidenceAbs.findings[0].evidence[0].evidence_id = '/abs/tests/a.test.ts#it@1:0:assertion_count';
    reject(evidenceAbs, 'evidence_id');

    const absoluteFiles = validDoc();
    absoluteFiles.scope.files = ['/abs/tests/a.test.ts'];
    expect(validateSchema(absoluteFiles)).toBe(false);

    const parentFiles = validDoc();
    parentFiles.scope.files = ['tests/../a.test.ts'];
    expect(validateSchema(parentFiles)).toBe(false);
  });

  it('rejects secrets and machine-specific absolute paths in any string value', () => {
    const secretCases: Array<[string, string]> = [
      ['provider token', 'sk-abcdefghijklmnopqrstuv'],
      ['provider token', 'ghp_abcdefghijklmnopqrstuvwxyz0123'],
      ['Bearer credential', 'Bearer abcdefghijklmnop'],
      ['secret-like assignment', 'token=supersecretvalue'],
      ['secret-like assignment', 'api_key: "abc123"'],
      ['secret-like flag', '--password hunter2'],
    ];
    for (const [name, value] of secretCases) {
      const doc = validDoc();
      doc.limitations = [{ kind: 'partial', detail: value }];
      const errors = validateBaselineDocument(doc);
      expect(errors.join('\n')).toContain('secret-like content');
      expect(errors.join('\n')).toContain(name);
    }

    const machinePath = validDoc();
    machinePath.findings[0].evaluation.limitations = [
      { kind: 'unavailable', detail: 'collected from /Users/someone/project/file.ts' },
    ];
    reject(machinePath, 'machine-specific absolute path');

    // A redacted sentinel is allowed (no secret captured).
    const redacted = validDoc();
    redacted.limitations = [{ kind: 'partial', detail: 'token=[REDACTED]' }];
    expect(validateBaselineDocument(redacted)).toEqual([]);
  });

  it('reports every failure at once rather than stopping at the first', () => {
    const doc = validDoc();
    doc.completeness = 'NOPE';
    doc.findings[0].outcome = 'NOPE';
    const errors = validateBaselineDocument(doc);
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.join('\n')).toContain('completeness');
    expect(errors.join('\n')).toContain('findings[0].outcome');
  });
});

describe('assert helpers', () => {
  it('assertValidBaselineText returns the parsed baseline for valid text', () => {
    const baseline = validBaseline();
    const parsed = assertValidBaselineText(JSON.stringify(baseline));
    expect(parsed).toEqual(baseline);
  });

  it('assertValidBaselineText throws BaselineError naming the failures', () => {
    expect(() => assertValidBaselineText('{bad')).toThrow(BaselineError);
    expect(() => assertValidBaselineText('{bad')).toThrow(/invalid baseline: malformed JSON/);
  });

  it('assertValidBaselineDocument returns the document unchanged when valid and throws otherwise', () => {
    const doc = validDoc();
    expect(assertValidBaselineDocument(doc)).toBe(doc);
    expect(() => assertValidBaselineDocument({})).toThrow(BaselineError);
  });
});

describe('valid fixture sanity (guards the assertions above against drift)', () => {
  it('the valid fixture pins repo-relative paths, fixed fingerprint, and fixed timestamp', () => {
    const doc = validDoc();
    expect(doc.scope.files).toEqual([CART_FILE]);
    expect(doc.config.fingerprint).toBe(FIXED_FINGERPRINT);
    expect(doc.timestamp).toBe(FIXED_TIMESTAMP);
    expect(JSON.stringify(doc)).not.toContain('"test_id"');
  });
});
