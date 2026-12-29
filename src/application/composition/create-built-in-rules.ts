/**
 * Composition factory — built-in rule registry (WP-02 task 2).
 *
 * The composition module is the ONLY place in src/ that imports concrete
 * rules. Mirrors the ten registerRule() calls that src/cli.ts main() makes
 * today, in the same order, and registers all ten unconditionally (OQ-2
 * default — config-driven enabled-gating stays in the CLI layer). Each call
 * returns a fresh registry, so callers never share module-global state.
 */

import { createDefaultRuleRegistry, type RuleRegistry } from '../../rules/registry';
import { CT_INT_001 } from '../../rules/ct-int-001';
import { CT_INT_003 } from '../../rules/ct-int-003';
import { CT_INT_004 } from '../../rules/ct-int-004';
import { CT_INT_005 } from '../../rules/ct-int-005';
import { CT_COV_001 } from '../../rules/ct-cov-001';
import { CT_MUT_001 } from '../../rules/ct-mut-001';
import { CT_FRESH_001 } from '../../rules/ct-fresh-001';
import { CT_INT_006 } from '../../rules/ct-int-006';
import { CT_DET_001 } from '../../rules/ct-det-001';
import { CT_EXC_001 } from '../../rules/ct-exc-001';

/** Factory for a fresh RuleRegistry with the 10 built-in rules registered. */
export function createBuiltInRuleRegistry(): RuleRegistry {
  const registry = createDefaultRuleRegistry();
  registry.registerRule(CT_INT_001);
  registry.registerRule(CT_INT_003);
  registry.registerRule(CT_INT_004);
  registry.registerRule(CT_INT_005);
  registry.registerRule(CT_COV_001);
  registry.registerRule(CT_MUT_001);
  registry.registerRule(CT_FRESH_001);
  registry.registerRule(CT_INT_006);
  registry.registerRule(CT_DET_001);
  registry.registerRule(CT_EXC_001);
  return registry;
}
