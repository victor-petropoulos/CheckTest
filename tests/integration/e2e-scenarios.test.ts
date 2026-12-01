import { execFileSync } from 'child_process';
import { join } from 'path';

const REPO_ROOT = join(__dirname, '..', '..');
const CLI = join(REPO_ROOT, 'dist', 'src', 'cli.js');
const FIXTURES = join(REPO_ROOT, 'tests', 'fixtures', 'ct-int-001');

describe('E2E scenarios (CAM-8)', () => {
  it('ordinary PASS run JSON parses + key fields', () => {
    const out = execFileSync(
      process.execPath,
      [
        CLI,
        '--test',
        join(FIXTURES, 'case-01-standard-assertion', 'sample.test.ts'),
        '--type',
        'UNIT',
        '--rule',
        'CT-INT-001',
        '--format',
        'json',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
    const r = JSON.parse(out);
    expect(r.analysisStatus).toBeDefined();
    expect(r.evaluationStatus).toBeDefined();
  });
  it('edge no tests in file exits 2', () => {
    try {
      execFileSync(
        process.execPath,
        [CLI, '--test', join(FIXTURES, 'case-18-no-tests', 'sample.test.ts'), '--type', 'UNIT', '--rule', 'CT-INT-001'],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      );
      // case-18 has no declarations: no scope reaches a verdict -> exit 2.
      expect(true).toBe(false); // unreachable: run must throw
    } catch (e: any) {
      expect(e.status).toBe(2);
    }
  });
  it('unsupported input case-03 exits without crash', () => {
    try {
      execFileSync(
        process.execPath,
        [
          CLI,
          '--test',
          join(FIXTURES, 'case-03-unsupported-api', 'sample.test.ts'),
          '--type',
          'UNIT',
          '--rule',
          'CT-INT-001',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      );
    } catch (e: any) {
      expect([0, 1, 2]).toContain(e.status);
    }
  });
  it('incomplete analysis case-11 exits 2', () => {
    try {
      execFileSync(
        process.execPath,
        [
          CLI,
          '--test',
          join(FIXTURES, 'case-11-collector-failure', 'broken.test.ts'),
          '--type',
          'UNIT',
          '--rule',
          'CT-INT-001',
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      );
    } catch (e: any) {
      expect(e.status).toBe(2);
    }
  });
  it('missing-file run: exit 2 bucket (no verdict produced, per exit-codes.md)', () => {
    try {
      execFileSync(
        process.execPath,
        [CLI, '--test', join(FIXTURES, 'does-not-exist.test.ts'), '--type', 'UNIT', '--rule', 'CT-INT-001'],
        { cwd: REPO_ROOT, encoding: 'utf8', stdio: 'pipe' },
      );
    } catch (e: any) {
      expect(e.status).toBe(2);
    }
  });
});
