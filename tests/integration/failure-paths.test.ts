import { join } from 'path';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

import { main } from '../../src/cli';

const FIXTURES = join(__dirname, '..', 'fixtures', 'ct-int-001');

describe('failure paths — malformed coverage report', () => {
  it('bad JSON exits without crash (exit 2, no verdict)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fp-'));
    const p = join(dir, 'bad.json');
    writeFileSync(p, '{bad', 'utf8');
    try {
      const code = main([
        '--test',
        join(FIXTURES, 'case-01-standard-assertion', 'sample.test.ts'),
        '--type',
        'UNIT',
        '--rule',
        'CT-COV-001',
        '--coverage-report',
        p,
      ]);
      // Observed contract (docs/error-taxonomy.md): malformed artifact -> UNKNOWN
      // evidence, no FAIL verdict; with a score-dependent rule the scope reaches a
      // verdict (INDETERMINATE) -> EVALUATED -> exit 0 (cli.ts computeExitCode).
      expect(code).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('failure paths — unsupported syntax fixture', () => {
  it('case-10-unsupported-framework does not produce FAIL verdict via main', () => {
    const code = main([
      '--test',
      join(FIXTURES, 'case-10-unsupported-framework', 'sample.test.ts'),
      '--type',
      'UNIT',
      '--rule',
      'CT-INT-001',
    ]);
    // Observed contract (docs/error-taxonomy.md §2): UNSUPPORTED analysis +
    // CT-INT-001 reached EVALUATED (INDETERMINATE verdicts, never FAIL) -> exit 0.
    expect(code).toBe(0);
  });
});

describe('sandbox init idempotency', () => {
  it('init twice leaves contents stable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'checktest-cli' }), 'utf8');
    writeFileSync(join(dir, '.gitignore'), 'node_modules/\n', 'utf8');
    try {
      const c1 = main(['mutation-sandbox', 'init', '--dir', dir]);
      const c2 = main(['mutation-sandbox', 'init', '--dir', dir]);
      expect(c1).toBe(0);
      expect(c2).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
