/** Shared helpers for tests/policy (policy evaluation boundary, P4.2). */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import {
  DEFAULT_POLICY_CONDITIONS,
  type PolicyAction,
  type PolicyCondition,
  type PolicyConfig,
  type PolicyException,
} from '../../src/policy';

const createdDirs: string[] = [];

export function makeTmpDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
}

export function cleanupTmpDirs(): void {
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Build a resolved PolicyConfig; overrides apply on top of all-ignore defaults unless `baseOnDefaults`. */
export function makeConfig(
  overrides: Partial<Record<PolicyCondition, PolicyAction>> = {},
  exceptions: PolicyException[] = [],
  baseOnDefaults = false,
): PolicyConfig {
  const baseline = baseOnDefaults
    ? DEFAULT_POLICY_CONDITIONS
    : ({
        new_failures: 'ignore',
        existing_failures: 'ignore',
        indeterminate: 'ignore',
        incomplete_analysis: 'ignore',
        unsupported_capability: 'ignore',
        not_applicable: 'ignore',
      } as Record<PolicyCondition, PolicyAction>);
  return { conditions: { ...baseline, ...overrides }, exceptions };
}
