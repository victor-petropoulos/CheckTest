/**
 * Helpers for P4.4 CI workflow tests: extract an inline `run:` script from
 * `.github/workflows/checktest-ci-example.yml` and execute it with the same
 * bash shell GitHub Actions uses on ubuntu runners. No YAML dependency — the
 * workflow is simple fixed-indent YAML and the extractor pins the exact step
 * block so a missing/renamed step fails loudly.
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import { join } from 'path';

export const REPO_ROOT = join(__dirname, '..', '..');
// Test-only override: lets a security test run the same assertions against a
// mutated COPY to prove red-capability. Unset = the real workflow under test.
export const WORKFLOW_PATH =
  process.env.CHECKTEST_WORKFLOW_PATH ?? join(REPO_ROOT, '.github', 'workflows', 'checktest-ci-example.yml');

export function workflowText(): string {
  return readFileSync(WORKFLOW_PATH, 'utf8');
}

export function extractStepRun(workflow: string, stepName: string): string {
  const lines = workflow.split('\n');
  const start = lines.findIndex((line) => line.trim() === `- name: ${stepName}`);
  if (start === -1) throw new Error(`step '${stepName}' not found in workflow`);
  const stepIndent = lines[start].search(/\S/);

  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (line.trim() !== '' && line.search(/\S/) <= stepIndent) break;
    end += 1;
  }
  const block = lines.slice(start, end);
  const runIdx = block.findIndex((line) => /^\s*run:\s*\|\s*$/.test(line));
  if (runIdx === -1) throw new Error(`step '${stepName}' has no block run: |`);
  const runIndent = block[runIdx].search(/\S/);

  const script: string[] = [];
  for (let index = runIdx + 1; index < block.length; index += 1) {
    const line = block[index];
    if (line.trim() === '') {
      script.push('');
      continue;
    }
    const indent = line.search(/\S/);
    if (indent <= runIndent) break;
    script.push(line.slice(indent));
  }
  while (script.length > 0 && script[script.length - 1] === '') script.pop();
  return script.join('\n');
}

export interface StepResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

export function runWorkflowStep(stepName: string, env: Record<string, string>, cwd: string): StepResult {
  const script = extractStepRun(workflowText(), stepName);
  const result = spawnSync('bash', ['-c', script], {
    cwd,
    env: { PATH: process.env.PATH ?? '', ...env },
    encoding: 'utf8',
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}
