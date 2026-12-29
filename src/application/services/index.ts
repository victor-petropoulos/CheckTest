/** Application services barrel (WP-02 task 4). */

import { CheckApplication, type CheckApplicationDependencies } from './check-application';

export { CheckApplication } from './check-application';
export type {
  CheckApplicationDependencies,
  CheckRequest,
  CheckResponse,
  CheckRuleEvaluation,
} from './check-application';
export { applyEvidenceProviders, tsxParseWarning, MAX_MUTATION_REPORT_BYTES } from './evidence-providers';
export type { EvidenceProviderOptions } from './evidence-providers';
export { createCheckRunner, resolveAnalysisAdapter, UnsupportedDispatchError } from './check-run';
export type {
  CheckRunner,
  CheckRunnerApplication,
  CheckRunnerDependencies,
  CheckRunOptions,
  CheckRunResult,
} from './check-run';

/** Factory: construction entry point for the generic check service. */
export function createCheckApplication(dependencies: CheckApplicationDependencies): CheckApplication {
  return new CheckApplication(dependencies);
}
