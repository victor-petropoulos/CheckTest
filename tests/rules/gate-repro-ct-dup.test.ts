/**
 * Non-registration pin for CT-DUP-001 — UNREGISTERED prototype (WP3 task 9;
 * contract §1/§8, ADR-058 §2). CT-DEMO-001 pattern
 * (tests/rules/gate-repro-ct-demo.test.ts case (a)).
 *
 * Registration is the composition point (`registerRule` in src/rules/registry.ts),
 * so these five pins guard exactly that point:
 *   (a) src/cli.ts main() has no registration call for CT_DUP_001,
 *   (b) tests/integration/fixtures.test.ts has no registration call for CT_DUP_001,
 *   (c) the registry does not resolve CT-DUP-001 (getRule / allRules),
 *   (d) tests/conformance/harness.ts carries no CT-DUP-001 entry (contract §8:
 *       the prototype stays unwired from conformance),
 *   (e) the exported module is informational-only (`severity: 'info'`) and DRAFT
 *       (excluded from default runs, evaluated only when named explicitly —
 *       contract §3.3/§4).
 *
 * The regex sources below ARE the pin: no literal registerRule call for this
 * rule exists anywhere in src/ or tests/.
 */

import { readFileSync } from 'fs';
import { join } from 'path';

import { RuleStatus } from '../../src/core/rule';
import { CT_DUP_001 } from '../../src/rules/ct-dup-001';
import { createDefaultRuleRegistry } from '../../src/rules/registry';

const ROOT = join(__dirname, '..', '..');

function source(rel: string): string {
  return readFileSync(join(ROOT, rel), 'utf8');
}

/** Matches a registration call for CT_DUP_001 in any call-site spelling. */
const REGISTER_CALL = /registerRule\(\s*CT_DUP_001\s*\)/;

describe('CT-DUP-001 gate repro — unregistered prototype (ADR-058)', () => {
  it('(a) src/cli.ts has no registration call for CT_DUP_001', () => {
    expect(source('src/cli/index.ts')).not.toMatch(REGISTER_CALL);
  });

  it('(b) tests/integration/fixtures.test.ts has no registration call for CT_DUP_001', () => {
    expect(source('tests/integration/fixtures.test.ts')).not.toMatch(REGISTER_CALL);
  });

  it('(c) the registry does not resolve CT-DUP-001: getRule undefined, absent from allRules()', () => {
    const registry = createDefaultRuleRegistry();
    expect(registry.getRule(CT_DUP_001.id)).toBeUndefined();
    expect(registry.allRules().map((rule) => rule.id)).not.toContain(CT_DUP_001.id);
  });

  it('(d) the conformance harness carries no CT-DUP-001 entry (contract §8: stays unwired)', () => {
    // Quoted id = a registry key or import; the file's prose comment is not a key.
    expect(source('tests/conformance/harness.ts')).not.toContain("'CT-DUP-001'");
  });

  it('(e) the exported prototype is informational-only and DRAFT (excluded from default runs)', () => {
    expect(CT_DUP_001.id).toBe('CT-DUP-001');
    expect(CT_DUP_001.severity).toBe('info');
    expect(CT_DUP_001.status).toBe(RuleStatus.DRAFT);
  });
});
