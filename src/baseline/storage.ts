/**
 * Baseline storage: read-only loading and the §2.3 atomic write sequence.
 *
 * Write sequence (docs/baseline-contract.md §2.3): validate the generated
 * content, write a temporary file in the target's directory, read the temporary
 * file back and validate it, then atomically place it at the target (rename for
 * update; atomic no-clobber link for create). On any failure the prior target
 * stays byte-identical and the temporary file is removed; the target is never
 * opened or truncated in place.
 */

import { randomBytes } from 'crypto';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { basename, dirname, join } from 'path';
import { BaselineError, type Baseline } from './types';
import { assertValidBaselineText, assertValidBaselineDocument } from './validate';

/** Read a baseline file without creating or modifying anything. */
export function readBaselineText(targetPath: string): string {
  try {
    return readFileSync(targetPath, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') {
      throw new BaselineError(
        `baseline not found at '${targetPath}'; run 'checktest baseline create --test <path>' to create one, or pass --baseline <path>`,
      );
    }
    throw new BaselineError(`could not read baseline '${targetPath}': ${(error as Error).message}`);
  }
}

/** Read and validate an existing baseline. Missing/invalid are explicit errors. */
export function readAndValidateBaseline(targetPath: string): { baseline: Baseline; text: string } {
  const text = readBaselineText(targetPath);
  const baseline = assertValidBaselineText(text);
  return { baseline, text };
}

/** True when a file (or any path entry) already exists at `targetPath`. */
export function baselineExists(targetPath: string): boolean {
  return existsSync(targetPath);
}

export type BaselineWriteMode = 'exclusive' | 'replace';

function tempPathFor(targetPath: string): string {
  const suffix = `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
  return join(dirname(targetPath), `.${basename(targetPath)}.tmp-${suffix}`);
}

/**
 * Atomically write baseline content to `targetPath`.
 *
 * @param mode 'exclusive' refuses an existing target (baseline create);
 *   'replace' atomically replaces it (baseline update).
 */
export function writeBaselineAtomic(targetPath: string, content: string, mode: BaselineWriteMode): void {
  // Validate before touching the filesystem so an invalid document cannot
  // create directories, temp files, or alter the target.
  assertValidBaselineDocument(
    (() => {
      try {
        return JSON.parse(content) as unknown;
      } catch (error) {
        throw new BaselineError(`invalid baseline: malformed JSON: ${(error as Error).message}`);
      }
    })(),
  );

  if (mode === 'exclusive' && existsSync(targetPath)) {
    throw new BaselineError(
      `baseline already exists at '${targetPath}'; use 'checktest baseline update' to replace it`,
    );
  }

  const dir = dirname(targetPath);
  const tmp = tempPathFor(targetPath);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmp, content, { encoding: 'utf8', flag: 'wx' });
    // Read back and validate the exact bytes written to disk (contract §2.3 step 2).
    const readBack = readFileSync(tmp, 'utf8');
    if (readBack !== content) {
      throw new BaselineError('baseline write verification failed: temporary file bytes differ from generated content');
    }
    assertValidBaselineText(readBack);
    if (mode === 'exclusive') {
      // link(2) fails atomically when the target appeared in the meantime, so
      // create never overwrites an existing baseline even under a race.
      try {
        linkSync(tmp, targetPath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new BaselineError(
            `baseline already exists at '${targetPath}'; use 'checktest baseline update' to replace it`,
          );
        }
        throw error;
      }
      // The target now exists atomically; best-effort temp cleanup must not
      // turn a successful create into a reported failure.
      try {
        unlinkSync(tmp);
      } catch {
        // leftover hidden temp file only
      }
    } else {
      renameSync(tmp, targetPath);
    }
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Temp may not exist (validation failed before write, or rename moved it).
    }
    if (error instanceof BaselineError) throw error;
    throw new BaselineError(`could not write baseline '${targetPath}': ${(error as Error).message}`);
  }
}
