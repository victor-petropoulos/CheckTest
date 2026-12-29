/**
 * WP-02 task 9 — protected-contract regression tests for the composition boundary.
 *
 * Pins the composition root shape, a generic-adapter exercised path (D13), a
 * static import-graph guard over the composition module, and the CLI exit-code
 * contract for the case-01 fixture. No src/ changes.
 */

import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';

import type { Adapter } from '../../src/adapters/adapter';
import { AdapterRegistry } from '../../src/adapters/registry';
import { createApplication } from '../../src/application/composition';
import { CheckApplication } from '../../src/application/services';
import { main } from '../../src/cli';
import {
  AnalysisOutput,
  AnalysisStatus,
  CapabilityStatus,
  ClassificationSource,
  Completeness,
  TestType,
} from '../../src/core/analysis';
import { RuleRegistry } from '../../src/rules/registry';

const TEST_ADAPTER_ID = 'test-adapter';
const CASE_ROOT = join(__dirname, '..', 'fixtures', 'ct-int-001');

function fixture(caseName: string, file = 'sample.test.ts'): string {
  return join(CASE_ROOT, caseName, file);
}

function fixedAnalysis(): AnalysisOutput {
  return {
    subject: { id: 'subject-1', name: 'sample', file: 'sample.test.ts', language: 'test' },
    analysis: {
      status: AnalysisStatus.SUCCESS,
      completeness: Completeness.COMPLETE,
      scope: 'test-body',
      test_type: { value: TestType.UNIT, source: ClassificationSource.EXPLICIT },
    },
    evidence: {},
    capabilities: { assertion_count: CapabilityStatus.AVAILABLE },
  };
}

function testAdapter(collectAnalysis: Adapter['collectAnalysis']): Adapter {
  return {
    id: TEST_ADAPTER_ID,
    version: '0.0.0',
    language: 'test',
    extensions: ['.test.ts'],
    manifestSignatures: [],
    capabilities: { frameworks: ['test-framework'], assertionForms: ['expect-to-be'] },
    providerHints: [],
    collectAnalysis,
  };
}

describe('composition contract (WP-02 task 9)', () => {
  it('(a) createApplication() returns adapters (AdapterRegistry), rules (RuleRegistry), service (CheckApplication)', () => {
    const application = createApplication();

    expect(application.adapters).toBeInstanceOf(AdapterRegistry);
    expect(application.rules).toBeInstanceOf(RuleRegistry);
    expect(application.service).toBeInstanceOf(CheckApplication);
  });

  it('(b) the composed service executes a check with a test adapter and returns a non-empty report string (D13 exercised path)', () => {
    const analysis = fixedAnalysis();
    const collect = jest.fn(() => analysis);
    const application = createApplication();
    application.adapters.register(testAdapter(collect));

    const response = application.service.execute({
      testPath: 'sample.test.ts',
      adapterId: TEST_ADAPTER_ID,
      ruleIds: [],
    });

    expect(collect).toHaveBeenCalledWith('sample.test.ts', undefined);
    expect(response.analysis).toEqual(analysis);
    expect(typeof response.report).toBe('string');
    expect(response.report.length).toBeGreaterThan(0);
  });

  it('(c) composition module static import-graph: concrete adapter/rule import specifiers match only designated wiring files', () => {
    const compositionDir = join(__dirname, '..', '..', 'src', 'application', 'composition');
    const files = readdirSync(compositionDir)
      .filter((name) => name.endsWith('.ts'))
      .sort();

    // Forbidden concrete import specifiers named by the plan (task 9 acceptance).
    const forbidden = /adapters\/typescript|adapters\/python|rules\/ct-/;

    // Designated wiring files: ONLY these composition files may import concrete
    // built-ins (WP-02 composition boundary). OQ-4 Branch B keeps concrete
    // adapter/rule wiring in composition-owned factories/runner (not cli/services).
    const allowedConcreteImportFiles = ['check-runner.ts', 'create-built-in-adapters.ts', 'create-built-in-rules.ts'];

    const concreteImportFiles: string[] = [];
    for (const file of files) {
      const source = readFileSync(join(compositionDir, file), 'utf8');
      if (forbidden.test(source)) {
        concreteImportFiles.push(file);
      } else {
        // Literal per-file assertion: no forbidden concrete import specifier.
        expect(source).not.toMatch(forbidden);
      }
    }

    // Concrete imports are confined to the designated built-in wiring files.
    expect(concreteImportFiles).toEqual(allowedConcreteImportFiles);
    // The designated wiring files really do contain concrete imports (guard not vacuous).
    for (const file of allowedConcreteImportFiles) {
      const source = readFileSync(join(compositionDir, file), 'utf8');
      expect(source).toMatch(forbidden);
    }
    // Completeness guard: scanned the full expected composition surface.
    expect(files).toEqual(
      [
        'check-runner.ts',
        'create-application.ts',
        'create-built-in-adapters.ts',
        'create-built-in-rules.ts',
        'index.ts',
      ].sort(),
    );
  });

  describe('(d) CLI exit-code pin (case-01-standard-assertion, contract area 10)', () => {
    let stdout = '';
    let stderr = '';
    let stdoutSpy: jest.SpyInstance;
    let stderrSpy: jest.SpyInstance;

    beforeEach(() => {
      stdout = '';
      stderr = '';
      stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
        stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
        return true;
      });
      stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
        stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
        return true;
      });
    });

    afterEach(() => {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    });

    it('case-01-standard-assertion exits 0 with non-empty stdout (JSON report)', () => {
      const code = main(['--test', fixture('case-01-standard-assertion'), '--type', 'UNIT']);

      expect(code).toBe(0);
      expect(stderr).toBe('');
      expect(stdout.length).toBeGreaterThan(0);
      const json = JSON.parse(stdout) as Record<string, unknown>;
      expect(json.analysisStatus).toBe('SUCCESS');
    });
  });
});
