/**
 * Composition module entry point (WP-02 task 2; task 5 adds the top-level root).
 *
 * Re-exports the built-in composition factories and the top-level
 * createApplication() composition root. Consumers import from here, not from
 * the concrete-importing internals.
 */

export { createBuiltInAdapterRegistry } from './create-built-in-adapters';
export { createBuiltInRuleRegistry } from './create-built-in-rules';
export { createApplication, type ApplicationDependencies } from './create-application';
export { createDefaultCheckRunner, type DefaultCheckRunnerOptions } from './check-runner';
