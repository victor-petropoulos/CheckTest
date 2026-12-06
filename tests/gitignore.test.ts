/**
 * Unit tests for the shared `.gitignore` append mechanism (T1, D4).
 *
 * The mechanism was extracted from the mutation-sandbox (`src/sandbox/init.ts`
 * `appendGitignoreEntry`) so the sandbox and the run-log writer (T2,
 * `src/runlog.ts`) share ONE idempotent append. Only the MECHANISM moved here;
 * the caller owns the POLICY (which line, for which repo).
 *
 * Acceptance cases (plan T1):
 *   (a) entry appended once to a file lacking it and the file gains the exact line
 *   (b) a second append on the same file is a no-op (`already-present`, byte-identical)
 *   (c) an absent `.gitignore` is created with the line
 *   (d) an existing file without a trailing newline gets the separator then the line
 *   (e) the marker comment is emitted only when supplied and only before the first append
 *   (f) the required line is taken from the parameter (a non-`.checktest-sandbox/` line honored)
 *
 * Uses tmp dirs only — never the repo `.gitignore`.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

import { appendGitignoreEntry } from '../src/gitignore';

const TMP_ROOT = tmpdir();
const dirs: string[] = [];

function tmpDir(): string {
  const dir = mkdtempSync(join(TMP_ROOT, 'ct-gitignore-'));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('appendGitignoreEntry — append + idempotency', () => {
  // (a) entry appended once to a file lacking it and the file gains the exact line
  it('appends the required line to a file that lacks it', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    const action = appendGitignoreEntry(giPath, '.checktest-sandbox/');

    expect(action).toBe('appended');
    expect(readFileSync(giPath, 'utf8')).toBe('node_modules/\n.checktest-sandbox/\n');
  });

  // (b) a second append on the same file is a no-op (byte-identical)
  it('is idempotent: a second append returns already-present and leaves the file byte-identical', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest-sandbox/')).toBe('appended');
    const afterFirst = readFileSync(giPath, 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest-sandbox/')).toBe('already-present');
    expect(readFileSync(giPath, 'utf8')).toBe(afterFirst);
  });

  it('treats a padded/whitespace variant of the line as already-present (trimmed match)', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, '  .checktest-sandbox/  \n', 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest-sandbox/')).toBe('already-present');
    expect(readFileSync(giPath, 'utf8')).toBe('  .checktest-sandbox/  \n');
  });
});

describe('appendGitignoreEntry — file creation + trailing-newline edge', () => {
  // (c) an absent `.gitignore` is created with the line
  it('creates a missing .gitignore containing exactly the required line', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    expect(existsSync(giPath)).toBe(false);

    const action = appendGitignoreEntry(giPath, '.checktest/');

    expect(action).toBe('appended');
    expect(readFileSync(giPath, 'utf8')).toBe('.checktest/\n');
  });

  // (d) existing file without a trailing newline gets the separator then the line
  it('adds a separator when the existing file has no trailing newline', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/', 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest-sandbox/')).toBe('appended');
    expect(readFileSync(giPath, 'utf8')).toBe('node_modules/\n.checktest-sandbox/\n');
  });

  it('does not add a blank separator when the existing file ends with a newline', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    appendGitignoreEntry(giPath, '.checktest-sandbox/');
    expect(readFileSync(giPath, 'utf8')).toBe('node_modules/\n.checktest-sandbox/\n');
  });
});

describe('appendGitignoreEntry — marker comment', () => {
  // (e) marker emitted only when supplied and only before the first append
  it('emits the marker line immediately before the required line when supplied', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    const action = appendGitignoreEntry(giPath, '.checktest/', '# CheckTest run logs');

    expect(action).toBe('appended');
    expect(readFileSync(giPath, 'utf8')).toBe('node_modules/\n# CheckTest run logs\n.checktest/\n');
  });

  it('emits no marker line when none is supplied', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    appendGitignoreEntry(giPath, '.checktest/');
    const content = readFileSync(giPath, 'utf8');
    expect(content).toBe('node_modules/\n.checktest/\n');
    expect(content).not.toContain('#');
  });

  it('does not re-emit the marker on a second append (line present → already-present)', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest/', '# CheckTest run logs')).toBe('appended');
    const afterFirst = readFileSync(giPath, 'utf8');

    expect(appendGitignoreEntry(giPath, '.checktest/', '# CheckTest run logs')).toBe('already-present');
    expect(readFileSync(giPath, 'utf8')).toBe(afterFirst);
  });

  it('places the marker after the separator when the existing file lacks a trailing newline', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/', 'utf8');

    appendGitignoreEntry(giPath, '.checktest/', '# CheckTest run logs');
    expect(readFileSync(giPath, 'utf8')).toBe('node_modules/\n# CheckTest run logs\n.checktest/\n');
  });
});

describe('appendGitignoreEntry — required line is a parameter', () => {
  // (f) a non-`.checktest-sandbox/` line is honored
  it('honors an arbitrary required line and does not hardcode the sandbox line', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'node_modules/\n', 'utf8');

    expect(appendGitignoreEntry(giPath, 'dist/')).toBe('appended');
    const content = readFileSync(giPath, 'utf8');
    expect(content).toBe('node_modules/\ndist/\n');
    expect(content).not.toContain('.checktest-sandbox/');
  });

  it('dedupes against the parameter, not the sandbox line', () => {
    const dir = tmpDir();
    const giPath = join(dir, '.gitignore');
    writeFileSync(giPath, 'dist/\n', 'utf8');

    expect(appendGitignoreEntry(giPath, 'dist/')).toBe('already-present');
    expect(appendGitignoreEntry(giPath, 'coverage/')).toBe('appended');
    expect(readFileSync(giPath, 'utf8')).toBe('dist/\ncoverage/\n');
  });
});
