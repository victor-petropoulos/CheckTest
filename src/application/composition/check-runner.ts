/**
 * Default check-runner composition (WP-02 task 7).
 *
 * Binds the composed application to the adapter-specific string values the
 * generic check runner (src/application/services/check-run.ts) cannot know:
 * the evidence key the TSX parse warning reads (EVIDENCE_ASSERTION_COUNT) and
 * the adapter id the core coverage provider applies to (the TypeScript adapter,
 * D-20261112-6). Concrete adapter knowledge lives here, in the composition
 * module, never in the generic service (§7.2; OQ-4 Branch B).
 *
 * The CLI passes its own `assertionEvidenceKey` (the EVIDENCE_ASSERTION_COUNT
 * import stays in src/cli.ts — E-01 open, OQ-4 Branch B) and its package
 * version; in-process callers (tests) get the built-in defaults.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { typescriptAdapter } from '../../adapters/typescript/adapter';
import { EVIDENCE_ASSERTION_COUNT } from '../../adapters/typescript/support';
import { createCheckRunner, type CheckRunner } from '../services';
import { createApplication, type ApplicationDependencies } from './create-application';

export interface DefaultCheckRunnerOptions {
  /** Composed application; defaults to a fresh createApplication(). */
  readonly application?: ApplicationDependencies;
  /** Evidence key the TSX parse warning reads; defaults to the TS adapter constant. */
  readonly assertionEvidenceKey?: string;
  /** CheckTest version for baseline view projections; defaults to package.json. */
  readonly version?: string;
}

/** Read package.json version relative to this module (src/ or dist/src/). */
function readVersion(): string {
  for (const candidate of [
    join(__dirname, '..', '..', '..', 'package.json'),
    join(__dirname, '..', '..', '..', '..', 'package.json'),
  ]) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  throw new Error('checktest: could not locate package.json to read version');
}

/** Factory: the full check pipeline over a composed application. */
export function createDefaultCheckRunner(options: DefaultCheckRunnerOptions = {}): CheckRunner {
  return createCheckRunner({
    application: options.application ?? createApplication(),
    assertionEvidenceKey: options.assertionEvidenceKey ?? EVIDENCE_ASSERTION_COUNT,
    coverageEvidenceAdapterId: typescriptAdapter.id,
    version: options.version ?? readVersion(),
  });
}
