/**
 * Jest isolation for the run-log feature (T3, plan risk register).
 *
 * Wired via jest `globalSetup` (NOT `setupFiles`): the integration suite spawns
 * child CLI processes (`execFileSync(process.execPath, [CLI, ...])`) that inherit
 * the REAL process env, while `setupFiles` only mutates the per-test sandbox env
 * — so a child CLI would write `.checktest/` into the repo root and append to the
 * repo `.gitignore`. Running in the main jest process sets the env before any
 * test environment OR child process starts.
 *
 * ONE tmp dir per test run (`jest --runInBand`, package.json) suffices; the new
 * logging tests override `CHECKTEST_LOG_DIR` explicitly with per-case tmp roots.
 */

import { mkdtempSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

export default function (): void {
  process.env.CHECKTEST_LOG_DIR = mkdtempSync(join(tmpdir(), 'checktest-log-'));
}
