/**
 * Composition root — top-level application factory (WP-02 task 5).
 *
 * The SINGLE composition point: wires the built-in adapter and rule factories
 * (task 2) into the generic CheckApplication service (task 4). Imports only
 * the application composition/services sub-modules — no concrete adapters, no
 * concrete rules, no CLI module, no baseline module. Each call returns fresh
 * registries, so callers never share module-global state.
 */

import { createCheckApplication, type CheckApplication, type CheckApplicationDependencies } from '../services';
import { createBuiltInAdapterRegistry } from './create-built-in-adapters';
import { createBuiltInRuleRegistry } from './create-built-in-rules';

/** The composed application: both registries plus the service wired to them. */
export interface ApplicationDependencies extends CheckApplicationDependencies {
  readonly service: CheckApplication;
}

/** Factory for a fresh, fully wired application. */
export function createApplication(): ApplicationDependencies {
  const adapters = createBuiltInAdapterRegistry();
  const rules = createBuiltInRuleRegistry();
  const service = createCheckApplication({ adapters, rules });
  return { adapters, rules, service };
}
