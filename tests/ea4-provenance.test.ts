import { join } from 'path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { createHash } from 'node:crypto';

import { buildProvenanceManifest, hashFile, writeProvenanceManifest } from '../src/provenance';
import { runIdentity } from '../src/reporters/json';
import { main } from '../src/cli';

const TMP = join(process.env.TMPDIR || tmpdir(), 'checktest-ea4-prov');

beforeEach(() => {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(TMP, { recursive: true });
});

afterEach(() => {
  rmSync(TMP, { recursive: true, force: true });
});

function writeTestFile(dir: string, content: string): string {
  const path = join(TMP, dir);
  mkdirSync(path, { recursive: true });
  const testFile = join(path, 'sample.test.ts');
  writeFileSync(testFile, content, 'utf8');
  return testFile;
}

const SAMPLE_TEST_TS = `
import { expect, test } from '@vitest/vitest';
test('passes', () => expect(1 + 1).toBe(2));
`;

describe('EA-4 Provenance identity-field validation', () => {
  it('determinism: buildProvenanceManifest twice → identical deterministic fields', () => {
    const testFile = writeTestFile('det', SAMPLE_TEST_TS);
    const opts1 = {
      testPath: testFile,
      rules: [],
      adapter: 'vitest',
      decidedBy: 'manifest' as const,
      manifestFramework: 'vitest',
      coverageReportPath: undefined,
      mutationReportPath: undefined,
      coverageSourceRevision: '',
      mutationSourceRevision: '',
      exitCode: 0,
      command: 'determinism-check',
    };
    const m1 = buildProvenanceManifest(opts1);
    const m2 = buildProvenanceManifest(opts1);
    // Remove non-deterministic timestamp field for comparison
    const { timestamp: ts1, ...m1Clean } = m1;
    const { timestamp: ts2, ...m2Clean } = m2;
    const idem = JSON.stringify(m1Clean) === JSON.stringify(m2Clean);
    expect(idem).toBe(true);
    // checktest_version read from package.json should be stable
    expect(m1.checktest_version).toBe(m2.checktest_version);
    // source sha256 and size should be identical on same input
    expect(m1.input.sha256).toBe(m2.input.sha256);
    expect(m1.input.size_bytes).toBe(m2.input.size_bytes);
  });

  it('tamper-detectability: hashFile matches independent sha256; modified file yields different hash', () => {
    const testFile = writeTestFile('tamper', SAMPLE_TEST_TS);
    const opts = {
      testPath: testFile,
      rules: [],
      adapter: 'vitest',
      decidedBy: 'manifest' as const,
      manifestFramework: 'vitest',
      coverageReportPath: undefined,
      mutationReportPath: undefined,
      coverageSourceRevision: '',
      mutationSourceRevision: '',
      exitCode: 0,
      command: 'tamper-check',
    };
    const m = buildProvenanceManifest(opts);
    // Verify recorded sha256 matches an INDEPENDENT computation (node:crypto
    // read directly — NOT the implementation's own hashFile; reviewer 2.4
    // finding: impl-vs-impl comparison only catches a degenerate hasher).
    const independent = createHash('sha256').update(readFileSync(testFile)).digest('hex');
    expect(m.input.sha256).toBe(independent);
    // Modify a copy in /tmp (never the repo fixture)
    const tampered = join(TMP, 'tampered.test.ts');
    writeFileSync(tampered, SAMPLE_TEST_TS.replace('passes', 'fails'), 'utf8');
    const tamperedHash = hashFile(tampered);
    // Recorded hash should NOT match tampered file hash
    expect(m.input.sha256).not.toBe(tamperedHash);
  });

  it('missing/absent-field honesty: no coverage report → coverage_report absent-or-null', () => {
    const testFile = writeTestFile('no-cov', SAMPLE_TEST_TS);
    const opts = {
      testPath: testFile,
      rules: [],
      adapter: 'vitest',
      decidedBy: 'manifest' as const,
      manifestFramework: 'vitest',
      coverageReportPath: undefined,
      mutationReportPath: undefined,
      coverageSourceRevision: '',
      mutationSourceRevision: '',
      exitCode: 0,
      command: 'no-cov-check',
    };
    const m = buildProvenanceManifest(opts);
    expect(m.external_evidence.coverage_report).toBeNull();
    expect('coverage_report' in m.external_evidence).toBe(true);
  });

  it('manifest written file round-trip: writeProvenanceManifest → readFileSync → JSON.parse equals built object', () => {
    const testFile = writeTestFile('roundtrip', SAMPLE_TEST_TS);
    const opts = {
      testPath: testFile,
      rules: [],
      adapter: 'vitest',
      decidedBy: 'manifest' as const,
      manifestFramework: 'vitest',
      coverageReportPath: undefined,
      mutationReportPath: undefined,
      coverageSourceRevision: '',
      mutationSourceRevision: '',
      exitCode: 0,
      command: 'roundtrip-check',
    };
    const m = buildProvenanceManifest(opts);
    const outPath = join(TMP, 'manifest.json');
    writeProvenanceManifest(outPath, m);
    const raw = readFileSync(outPath, 'utf8');
    const parsed = JSON.parse(raw);
    // Key sets identical
    const origKeys = new Set(Object.keys(m));
    const parsedKeys = new Set(Object.keys(parsed));
    expect(origKeys).toEqual(parsedKeys);
    // Value equality for top-level fields
    expect(m).toEqual(parsed);
  });

  it('config capture: explicitly provided knobs land in manifest config', () => {
    const testFile = writeTestFile('config', SAMPLE_TEST_TS);
    const configPath = join(TMP, 'checktest.config.json');
    writeFileSync(configPath, JSON.stringify({ rules: {} }), 'utf8');
    const opts = {
      testPath: testFile,
      rules: ['CT-INT-001'],
      adapter: 'typescript',
      decidedBy: 'flag' as const,
      exitCode: 0,
      command: 'config-check',
      config: {
        type: 'UNIT',
        format: 'sarif',
        ruleExplicit: true,
        adapter: 'typescript',
        coverageMap: ['src/a.ts=covered/a.ts'],
        perTestRun: true,
        perDeclarationCoverage: true,
        configSourceRevision: 'def5678',
        configPath,
      },
    };
    const m = buildProvenanceManifest(opts as Parameters<typeof buildProvenanceManifest>[0]);
    expect((m as unknown as { config?: unknown }).config).toEqual({
      type: 'UNIT',
      format: 'sarif',
      rules_explicit: true,
      adapter_requested: 'typescript',
      coverage_map: ['src/a.ts=covered/a.ts'],
      per_test_run: true,
      per_declaration_coverage: true,
      config_path: configPath,
      config_source_revision: 'def5678',
    });
    // Config fallback is visible even though it never reaches external_evidence.
    expect(m.run_identity).toEqual(runIdentity([testFile], ['CT-INT-001'], undefined));
    // Flag revision wins: config fallback is omitted once the flag is present.
    const flagged = buildProvenanceManifest({
      ...opts,
      coverageSourceRevision: 'abc1234',
      config: { sourceRevision: 'abc1234', configSourceRevision: 'def5678' },
    } as Parameters<typeof buildProvenanceManifest>[0]);
    expect((flagged as unknown as { config?: unknown }).config).toBeUndefined();
    expect(flagged.run_identity).toEqual(runIdentity([testFile], ['CT-INT-001'], 'abc1234'));
  });

  it('CLI flags are wired into manifest config capture', () => {
    const testFile = writeTestFile('cli-config', SAMPLE_TEST_TS);
    const configPath = join(TMP, 'cli.config.json');
    writeFileSync(configPath, JSON.stringify({ rules: {} }), 'utf8');
    const out = join(TMP, 'cli-config-manifest.json');
    const code = main([
      '--test',
      testFile,
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
      '--per-test-run',
      '--per-declaration-coverage',
      '--config',
      configPath,
      '--provenance',
      out,
    ]);
    expect(code).toBe(0);
    const m = JSON.parse(readFileSync(out, 'utf8')) as { config: Record<string, unknown> };
    expect(m.config).toMatchObject({
      type: 'UNIT',
      rules_explicit: true,
      per_test_run: true,
      per_declaration_coverage: true,
      config_path: configPath,
    });
  });

  it('privacy: environment variables are never recorded in the manifest (P2.6)', () => {
    const testFile = writeTestFile('env-leak', SAMPLE_TEST_TS);
    const sentinel = 'p26-ea4-env-sentinel-5d2e';
    const previous = process.env.CHECKTEST_EA4_SENTINEL;
    process.env.CHECKTEST_EA4_SENTINEL = sentinel;
    try {
      const m = buildProvenanceManifest({
        testPath: testFile,
        rules: [],
        adapter: 'vitest',
        decidedBy: 'manifest',
        manifestFramework: 'vitest',
        exitCode: 0,
        command: 'env-leak-check --token=[REDACTED]',
      });
      const raw = JSON.stringify(m);
      expect(raw).not.toContain(sentinel);
      expect(raw).not.toContain('CHECKTEST_EA4_SENTINEL');
      expect(m.command).toBe('env-leak-check --token=[REDACTED]');
    } finally {
      if (previous === undefined) delete process.env.CHECKTEST_EA4_SENTINEL;
      else process.env.CHECKTEST_EA4_SENTINEL = previous;
    }
  });
});

describe('EA-4 manifest run_identity matches the JSON wire', () => {
  const CASE = join(__dirname, 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts');
  let stdout = '';
  let stdoutSpy: jest.SpyInstance;

  beforeEach(() => {
    stdout = '';
    stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
      stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
      return true;
    });
  });

  afterEach(() => {
    stdoutSpy.mockRestore();
  });

  type Scenario = { name: string; coverage: boolean; flag?: string; configRevision?: string };

  const SCENARIOS: Scenario[] = [
    { name: 'plain', coverage: false },
    { name: 'flag-without-coverage', coverage: false, flag: 'rev-flag' },
    { name: 'coverage-with-flag', coverage: true, flag: 'rev-flag' },
    { name: 'coverage-without-flag', coverage: true },
    { name: 'config-only-revision', coverage: true, configRevision: 'rev-config-only' },
  ];

  function runScenario(s: Scenario): {
    wire: { id: string; revPinned: boolean };
    manifest: { id: string; revPinned: boolean };
  } {
    const out = join(TMP, `${s.name}.prov.json`);
    const args = ['--test', CASE, '--type', 'UNIT', '--rule', 'CT-INT-001', '--provenance', out];
    if (s.coverage) {
      const cov = join(TMP, `${s.name}.cov.json`);
      writeFileSync(cov, JSON.stringify({ covered: { 'to.ts': [0, 1, 0] } }), 'utf8');
      args.push('--coverage-report', cov, '--coverage-map', `${CASE}=to.ts`, '--per-test-run');
    }
    if (s.configRevision !== undefined) {
      const cfg = join(TMP, `${s.name}.config.json`);
      writeFileSync(cfg, JSON.stringify({ sourceRevision: s.configRevision, rules: {} }), 'utf8');
      args.push('--config', cfg);
    }
    if (s.flag !== undefined) args.push('--source-revision', s.flag);
    expect(main(args)).toBe(0);
    return {
      wire: (JSON.parse(stdout.trim()) as { run_identity: { id: string; revPinned: boolean } }).run_identity,
      manifest: (JSON.parse(readFileSync(out, 'utf8')) as { run_identity: { id: string; revPinned: boolean } })
        .run_identity,
    };
  }

  it.each(SCENARIOS)('$name: manifest.run_identity equals report.run_identity', (s) => {
    const { wire, manifest } = runScenario(s);
    expect(manifest.id).toMatch(/^run:[0-9a-f]{16}$/);
    expect(typeof manifest.revPinned).toBe('boolean');
    expect(manifest).toEqual(wire);
  });
});
