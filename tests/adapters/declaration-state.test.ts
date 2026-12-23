import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { AnalysisOutput, TestType } from '../../src/core/analysis';
import { Availability, CollectionStatus, EvidenceRecord } from '../../src/core/evidence';
import { collectAnalysis } from '../../src/adapters/typescript/collector';
import { EVIDENCE_ASSERTION_COUNT } from '../../src/adapters/typescript/support';

/**
 * WP3 plan task 1 — CT-INT-006 collector seam (contract §3,
 * docs/rules/ct-int-006-contract.md): `declaration_state` is an additive,
 * present-only field on the per-declaration `assertion_count` record.
 *
 * Read structurally so the assertions pin the emitted record shape against the
 * contract §3 field spec, independent of the TypeScript interface.
 */
interface ContractDeclarationState {
  classification:
    'unconditional-skip' | 'conditional-skip' | 'xfail' | 'focused' | 'pending' | 'conditional-uncertain' | 'none';
  condition?: string;
  condition_evaluable: boolean;
  framework_form: string;
  /** Gap (a): the state observation's own availability — KNOWN by construction. */
  availability: Availability;
}

function declarationStateOf(record: EvidenceRecord): ContractDeclarationState | undefined {
  return (record as unknown as { declaration_state?: ContractDeclarationState }).declaration_state;
}

/** Fixtures live outside the repo so a malformed one never reaches `tsc`. */
const tempDirs: string[] = [];

function writeFixture(source: string, name = 'sample.ts'): string {
  const dir = mkdtempSync(join(tmpdir(), 'checktest-fixture-'));
  tempDirs.push(dir);
  const file = join(dir, name);
  writeFileSync(file, source, 'utf8');
  return file;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const JEST_IMPORT = "import { expect, it } from '@jest/globals';\n";

function perTest(output: AnalysisOutput) {
  return output.tests ?? [];
}

function fileRecord(output: AnalysisOutput): EvidenceRecord {
  return output.evidence[EVIDENCE_ASSERTION_COUNT];
}

describe('declaration_state on the per-declaration assertion_count record (contract §3)', () => {
  it('it.skip → unconditional-skip with KNOWN state availability; count availability stays UNKNOWN', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.skip('skipped', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const skip = perTest(output).find((t) => t.test.declaration === 'it.skip');
    expect(skip).toBeDefined();
    const record = skip!.evidence[EVIDENCE_ASSERTION_COUNT];

    expect(declarationStateOf(record)).toEqual({
      classification: 'unconditional-skip',
      condition_evaluable: false,
      framework_form: 'it.skip',
      availability: Availability.KNOWN,
    });
    // Gap (a): the assertion COUNT stays blocked — value absent, availability
    // UNKNOWN — while the state observation inside it is KNOWN.
    expect(record.value).toBeUndefined();
    expect(record.availability).toBe(Availability.UNKNOWN);
    expect(record.coverage.status).toBe(CollectionStatus.PARTIAL);
  });

  it('it.only → focused and it.todo → pending, each with KNOWN state availability', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.only('focused', () => { expect(1).toBe(1); });\nit.todo('later');\n`),
      TestType.UNIT,
    );
    const tests = perTest(output);

    const only = tests.find((t) => t.test.declaration === 'it.only');
    expect(declarationStateOf(only!.evidence[EVIDENCE_ASSERTION_COUNT])).toEqual({
      classification: 'focused',
      condition_evaluable: false,
      framework_form: 'it.only',
      availability: Availability.KNOWN,
    });

    const todo = tests.find((t) => t.test.declaration === 'it.todo');
    expect(declarationStateOf(todo!.evidence[EVIDENCE_ASSERTION_COUNT])).toEqual({
      classification: 'pending',
      condition_evaluable: false,
      framework_form: 'it.todo',
      availability: Availability.KNOWN,
    });
  });

  it('it.skipIf keeps the condition verbatim and stays conditional-uncertain', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.skipIf(process.env.CI)('conditional', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const site = perTest(output).find((t) => t.test.declaration === 'it.skipIf');
    expect(site).toBeDefined();

    expect(declarationStateOf(site!.evidence[EVIDENCE_ASSERTION_COUNT])).toEqual({
      classification: 'conditional-uncertain',
      condition: 'process.env.CI',
      condition_evaluable: false,
      framework_form: 'it.skipIf',
      availability: Availability.KNOWN,
    });
  });

  it('a conditional callee stays conditional-uncertain with the deciding expression verbatim', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}(process.env.X ? it.skip : it)('maybe', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const site = perTest(output)[0];

    expect(declarationStateOf(site.evidence[EVIDENCE_ASSERTION_COUNT])).toEqual({
      classification: 'conditional-uncertain',
      condition: '(process.env.X ? it.skip : it)',
      condition_evaluable: false,
      framework_form: 'it.conditional',
      availability: Availability.KNOWN,
    });
  });

  it('an ordinary declaration carries no declaration_state (present-only)', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it('works', () => { expect(1).toBe(1); });\n`),
      TestType.UNIT,
    );
    const ordinary = perTest(output)[0];

    expect(declarationStateOf(ordinary.evidence[EVIDENCE_ASSERTION_COUNT])).toBeUndefined();
    expect(declarationStateOf(fileRecord(output))).toBeUndefined();
  });

  it('an unmapped modifier (countable it.each) is not classified', () => {
    const output = collectAnalysis(
      writeFixture(`${JEST_IMPORT}it.each([1, 2])('row %s', (n) => { expect(n).toBeGreaterThan(0); });\n`),
      TestType.UNIT,
    );
    const each = perTest(output).find((t) => t.test.declaration === 'it.each');
    expect(each).toBeDefined();

    expect(declarationStateOf(each!.evidence[EVIDENCE_ASSERTION_COUNT])).toBeUndefined();
  });

  it('the file-level aggregate record stays PARTIAL/UNKNOWN with no declaration_state (allScanned untouched)', () => {
    const output = collectAnalysis(
      writeFixture(
        `${JEST_IMPORT}it.skip('skipped', () => { expect(1).toBe(1); });\nit.only('only', () => { expect(1).toBe(1); });\n`,
      ),
      TestType.UNIT,
    );
    const aggregate = fileRecord(output);

    expect(declarationStateOf(aggregate)).toBeUndefined();
    expect(aggregate.availability).toBe(Availability.UNKNOWN);
    expect(aggregate.coverage.status).toBe(CollectionStatus.PARTIAL);
  });
});
