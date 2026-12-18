/**
 * Baseline storage tests (docs/baseline-contract.md §2.2–§2.3, §6.2).
 *
 * Pins the atomic write sequence: validate before touching the filesystem,
 * temp file in the target directory, read-back validation, atomic placement
 * (exclusive no-clobber link for create; rename for update), no temp-file
 * leftovers, and prior-baseline preservation on every failure path — including
 * a real write failure (read-only directory). All paths are temp dirs.
 */

import { chmodSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

import {
  BaselineError,
  baselineExists,
  readAndValidateBaseline,
  readBaselineText,
  serializeBaseline,
  writeBaselineAtomic,
} from '../../src/baseline';
import { cleanupTmpDirs, tmpDir, validBaseline } from './helpers';

afterAll(() => cleanupTmpDirs());

const VALID_CONTENT = serializeBaseline(validBaseline());

function tempEntries(dir: string, targetBasename: string): string[] {
  return readdirSync(dir).filter((name) => name.startsWith(`.${targetBasename}.tmp-`));
}

/** Run `fn` with `dir` chmodded read-only, always restoring write permission. */
function withReadOnlyDir<T>(dir: string, fn: () => T): T {
  chmodSync(dir, 0o500);
  try {
    return fn();
  } finally {
    chmodSync(dir, 0o700);
  }
}

describe('writeBaselineAtomic — create (exclusive)', () => {
  it('writes the target with the exact bytes and leaves no temp file', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');

    writeBaselineAtomic(target, VALID_CONTENT, 'exclusive');

    expect(readFileSync(target, 'utf8')).toBe(VALID_CONTENT);
    expect(tempEntries(dir, 'baseline.json')).toEqual([]);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
    expect(baselineExists(target)).toBe(true);
  });

  it('creates missing parent directories for the target', () => {
    const root = tmpDir();
    const target = join(root, '.checktest', 'baseline.json');

    writeBaselineAtomic(target, VALID_CONTENT, 'exclusive');

    expect(existsSync(target)).toBe(true);
    expect(readdirSync(join(root, '.checktest'))).toEqual(['baseline.json']);
  });

  it('refuses an existing target and leaves it byte-identical', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    const original = `${VALID_CONTENT}\n// original-marker\n`;
    writeFileSync(target, original, 'utf8');

    expect(() => writeBaselineAtomic(target, VALID_CONTENT, 'exclusive')).toThrow(BaselineError);
    expect(() => writeBaselineAtomic(target, VALID_CONTENT, 'exclusive')).toThrow(/already exists/);
    expect(readFileSync(target, 'utf8')).toBe(original);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('validates BEFORE touching the filesystem: invalid content creates no dir, no target, no temp', () => {
    const root = tmpDir();
    const target = join(root, 'never-created', 'baseline.json');

    expect(() => writeBaselineAtomic(target, '{not json', 'exclusive')).toThrow(/malformed JSON/);
    expect(() => writeBaselineAtomic(target, JSON.stringify({ baselineFormatVersion: 2 }), 'exclusive')).toThrow(
      /unsupported baselineFormatVersion/,
    );
    expect(existsSync(join(root, 'never-created'))).toBe(false);
    expect(existsSync(target)).toBe(false);
  });

  it('rejects secret-bearing content before writing anything', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    const bad = JSON.parse(VALID_CONTENT) as Record<string, unknown>;
    bad.limitations = [{ kind: 'partial', detail: 'token=supersecretvalue' }];

    expect(() => writeBaselineAtomic(target, JSON.stringify(bad), 'exclusive')).toThrow(/secret-like content/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('write failure in a read-only directory throws BaselineError and leaves no temp or target', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');

    expect(() => withReadOnlyDir(dir, () => writeBaselineAtomic(target, VALID_CONTENT, 'exclusive'))).toThrow(
      BaselineError,
    );
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('writeBaselineAtomic — update (replace)', () => {
  it('atomically replaces an existing target and leaves no temp file', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, '{"baselineFormatVersion": 1}\n', 'utf8');

    writeBaselineAtomic(target, VALID_CONTENT, 'replace');

    expect(readFileSync(target, 'utf8')).toBe(VALID_CONTENT);
    expect(tempEntries(dir, 'baseline.json')).toEqual([]);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('creates the target when absent (replace mode is not exclusive)', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeBaselineAtomic(target, VALID_CONTENT, 'replace');
    expect(readFileSync(target, 'utf8')).toBe(VALID_CONTENT);
  });

  it('invalid incoming content leaves the prior baseline byte-identical (validation before replace)', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, VALID_CONTENT, 'utf8');

    expect(() => writeBaselineAtomic(target, '{"baselineFormatVersion": 2}', 'replace')).toThrow(BaselineError);
    expect(() => writeBaselineAtomic(target, '{broken', 'replace')).toThrow(/malformed JSON/);
    expect(readFileSync(target, 'utf8')).toBe(VALID_CONTENT);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('a write failure (read-only directory) preserves the prior baseline byte-identical', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, VALID_CONTENT, 'utf8');

    expect(() => withReadOnlyDir(dir, () => writeBaselineAtomic(target, VALID_CONTENT, 'replace'))).toThrow(
      BaselineError,
    );
    expect(readFileSync(target, 'utf8')).toBe(VALID_CONTENT);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });
});

describe('read helpers — read-only, explicit missing/invalid errors', () => {
  it('readBaselineText returns the file text and never creates or modifies anything', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, VALID_CONTENT, 'utf8');

    expect(readBaselineText(target)).toBe(VALID_CONTENT);
    expect(readdirSync(dir)).toEqual(['baseline.json']);
  });

  it('readBaselineText on a missing path throws BaselineError naming the path and creates nothing', () => {
    const dir = tmpDir();
    const target = join(dir, 'nested', 'missing.json');

    expect(() => readBaselineText(target)).toThrow(BaselineError);
    expect(() => readBaselineText(target)).toThrow(/baseline not found/);
    expect(existsSync(join(dir, 'nested'))).toBe(false);
  });

  it('readAndValidateBaseline returns parsed baseline + text for a valid file', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, VALID_CONTENT, 'utf8');

    const { baseline, text } = readAndValidateBaseline(target);
    expect(text).toBe(VALID_CONTENT);
    expect(baseline.baselineFormatVersion).toBe(1);
    expect(baseline.findings).toHaveLength(1);
  });

  it('readAndValidateBaseline rejects invalid/malformed content without modifying the file', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    writeFileSync(target, '{"baselineFormatVersion": 99}', 'utf8');

    expect(() => readAndValidateBaseline(target)).toThrow(BaselineError);
    expect(() => readAndValidateBaseline(target)).toThrow(/unsupported baselineFormatVersion 99/);
    expect(readFileSync(target, 'utf8')).toBe('{"baselineFormatVersion": 99}');
  });

  it('baselineExists is false for an absent path and true once a baseline is written', () => {
    const dir = tmpDir();
    const target = join(dir, 'baseline.json');
    expect(baselineExists(target)).toBe(false);
    writeBaselineAtomic(target, VALID_CONTENT, 'exclusive');
    expect(baselineExists(target)).toBe(true);
  });
});

describe('storage test harness guard', () => {
  it('tmpDir returns distinct directories', () => {
    const a = tmpDir('ct-baseline-guard-');
    const b = tmpDir('ct-baseline-guard-');
    expect(a).not.toBe(b);
  });
});
