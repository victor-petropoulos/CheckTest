import { execFileSync, spawn } from 'child_process';
import { join } from 'path';

const CLI = join(process.cwd(), 'dist', 'src', 'cli', 'index.js');

describe('interruption (SIGINT) handling', () => {
  it('normal run unaffected by handler registration (--version exit 0, output non-empty)', () => {
    const out = execFileSync(process.execPath, [CLI, '--version'], {
      encoding: 'utf8',
      stdio: 'pipe',
    });
    expect(out.trim().length).toBeGreaterThan(0);
  });

  it('completed run before SIGINT keeps its normal exit code (handler does not disturb it)', (done) => {
    // Contract mirror of docs/error-taxonomy.md §5: SIGINT maps to exit 1 only
    // while the CLI has pending work; a completed run keeps its verdict-driven
    // code (case-01 EVALUATED -> 0).
    const child = spawn(
      process.execPath,
      [
        CLI,
        'check',
        '--test',
        join(process.cwd(), 'tests', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts'),
        '--rule',
        'CT-INT-001',
        '--format',
        'json',
      ],
      { stdio: 'pipe' },
    );
    let out = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.on('exit', (code) => {
      try {
        expect(code).toBe(0);
        expect(JSON.parse(out).analysisStatus).toBe('SUCCESS');
        done();
      } catch (e) {
        done(e);
      }
    });
    setTimeout(() => child.kill('SIGINT'), 400);
  });

  it('SIGINT during module load (before registration) is OS-default signal death', (done) => {
    const child = spawn(process.execPath, [CLI, '--help'], { stdio: 'ignore' });
    child.kill('SIGINT');
    child.on('exit', (code, signal) => {
      try {
        expect(signal).toBe('SIGINT');
        done();
      } catch (e) {
        done(e);
      }
    });
  });
});
