/**
 * Composition factory — built-in adapter registry (WP-02 task 2).
 *
 * The composition module is the ONLY place in src/ that imports concrete
 * adapters: the generic AdapterRegistry (src/adapters/registry.ts) stays free
 * of concrete-adapter imports. Each call returns a fresh registry, so callers
 * never share module-global state. Registration order mirrors the shipped
 * default registry: TypeScript adapter first, Python adapter second.
 */

import { AdapterRegistry } from '../../adapters/registry';
import { typescriptAdapter } from '../../adapters/typescript/adapter';
import { pythonAdapter } from '../../adapters/python/adapter';

/** Factory for a fresh AdapterRegistry with the built-in adapters registered. */
export function createBuiltInAdapterRegistry(): AdapterRegistry {
  const registry = new AdapterRegistry();
  registry.register(typescriptAdapter);
  registry.register(pythonAdapter);
  return registry;
}
