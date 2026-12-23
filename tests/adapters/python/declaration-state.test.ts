import { join } from 'path';

import { Availability, EvidenceRecord } from '../../../src/core/evidence';
import { collectAnalysis, type SubstrateProbe } from '../../../src/adapters/python/collector';

/**
 * WP3 plan task 6 (R1/R2) — Python declaration-state recognition in BOTH
 * substrates (tree-sitter walk + embedded python3-ast AST_SCRIPT), carried as
 * the present-only `declaration_state` field on the per-declaration
 * `assertion_count` record (docs/rules/ct-int-006-contract.md §3/§9).
 */

const FIXTURES = join(__dirname, 'fixtures');
const FIXTURE = join(FIXTURES, 'python_declaration_states.py');

/** Simulated prebuild miss: forces the earned python3-ast fallback substrate. */
const NO_NATIVE: SubstrateProbe = {
  require(id: string): unknown {
    throw new Error(`simulated prebuild miss for ${id}`);
  },
};

interface ContractDeclarationState {
  classification: string;
  condition?: string;
  condition_evaluable: boolean;
  framework_form: string;
  availability: Availability;
}

function declarationStateOf(record: EvidenceRecord): ContractDeclarationState | undefined {
  return (record as unknown as { declaration_state?: ContractDeclarationState }).declaration_state;
}

const KNOWN = Availability.KNOWN;

const EXPECTED: Record<string, ContractDeclarationState> = {
  test_pytest_skip: {
    classification: 'unconditional-skip',
    condition_evaluable: false,
    framework_form: 'pytest.mark.skip',
    availability: KNOWN,
  },
  test_pytest_skip_bare: {
    classification: 'unconditional-skip',
    condition_evaluable: false,
    framework_form: 'pytest.mark.skip',
    availability: KNOWN,
  },
  test_pytest_skipif: {
    classification: 'conditional-uncertain',
    condition: '1 == 2',
    condition_evaluable: false,
    framework_form: 'pytest.mark.skipif',
    availability: KNOWN,
  },
  test_pytest_skipif_parens: {
    classification: 'conditional-uncertain',
    condition: '1 == 2',
    condition_evaluable: false,
    framework_form: 'pytest.mark.skipif',
    availability: KNOWN,
  },
  test_pytest_xfail: {
    classification: 'xfail',
    condition_evaluable: false,
    framework_form: 'pytest.mark.xfail',
    availability: KNOWN,
  },
  test_unit_skip: {
    classification: 'unconditional-skip',
    condition_evaluable: false,
    framework_form: 'unittest.skip',
    availability: KNOWN,
  },
  test_unit_skipif: {
    classification: 'conditional-uncertain',
    condition: '1 == 2',
    condition_evaluable: false,
    framework_form: 'unittest.skipIf',
    availability: KNOWN,
  },
  test_unit_expected_failure: {
    classification: 'xfail',
    condition_evaluable: false,
    framework_form: 'unittest.expectedFailure',
    availability: KNOWN,
  },
};

function statesByName(
  output: ReturnType<typeof collectAnalysis>,
): Array<[string, ContractDeclarationState | undefined]> {
  return (output.tests ?? []).map((scope) => [scope.test.name, declarationStateOf(scope.evidence['assertion_count'])]);
}

describe('python declaration_state — R1/R2 skip and xfail recognition (both substrates)', () => {
  const substrates: Array<[string, SubstrateProbe | undefined]> = [
    ['tree-sitter substrate', undefined],
    ['python3-ast fallback substrate', NO_NATIVE],
  ];

  it.each(substrates)('%s classifies every named R1/R2 form', (_label, probe) => {
    const output = collectAnalysis(FIXTURE, probe === undefined ? {} : { substrateProbe: probe });
    const byName = new Map(statesByName(output));

    for (const [name, expected] of Object.entries(EXPECTED)) {
      expect(byName.get(name)).toEqual(expected);
    }
    // Present-only: ordinary and unrecognized-marker declarations carry none.
    expect(byName.get('test_ordinary')).toBeUndefined();
    expect(byName.get('test_unrecognized_marker')).toBeUndefined();
    // File-level aggregate record never carries declaration_state.
    expect(declarationStateOf(output.evidence['assertion_count'])).toBeUndefined();
  });

  it('both substrates emit identical per-declaration declaration_state', () => {
    const native = collectAnalysis(FIXTURE);
    const fallback = collectAnalysis(FIXTURE, { substrateProbe: NO_NATIVE });

    expect(statesByName(fallback)).toEqual(statesByName(native));
  });
});
