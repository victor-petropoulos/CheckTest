/**
 * WP6 task 5 (EM-5) — justified differences rollup test.
 *
 * Asserts that:
 *   (a) every per-language override path in every sidecar has a corresponding
 *       justifiedDifferences entry with reason + decisionRef, and
 *   (b) the rollup list at docs/conformance/justified-differences.md (tracked)
 *       matches the enumerated set of fixtureId | override path | reason | decisionRef.
 *
 * Amendment A-WP6-1: tests-only, no harness.ts edit, no fixture edit, no src change.
 */

import { loadFixture, overridePaths, checkJustifiedDifferences } from './harness';
import type { Sidecar } from './harness';

const FIXTURE_IDS = [
  'CF-ASSERT-001',
  'CF-ASSERT-002',
  'CF-ASSERT-003',
  'CF-COND-001',
  'CF-HELPER-001',
  'CF-INCOMP-001',
  'CF-MUT-001',
  'CF-NEST-001',
  'CF-NORULE-001',
  'CF-PARAM-001',
  'CF-PARAM-002',
  'CF-SETUP-001',
  'CF-UNSUP-001',
] as const;

const LANGUAGES = ['ts', 'python'] as const;

/** Extract all override paths from a sidecar's ByLanguage branches. */
function extractOverridePaths(
  sidecar: Sidecar,
): Array<{ fixtureId: string; path: string; reason: string; decisionRef: string; language: string }> {
  const results: Array<{ fixtureId: string; path: string; reason: string; decisionRef: string; language: string }> = [];
  const justified = sidecar.justifiedDifferences ?? {};

  for (const language of ['ts', 'python']) {
    for (const p of overridePaths(sidecar, language as 'ts' | 'python')) {
      const j = justified[p];
      results.push({
        fixtureId: sidecar.fixtureId,
        path: p,
        reason: j ? j.reason : 'override without justification: ' + p,
        decisionRef: j ? j.decisionRef : 'N/A — missing justification',
        language,
      });
    }
  }
  return results;
}

function parseTableRow(row: string): string[] | null {
  const cells: string[] = [];
  let current = '';
  let inEscape = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i];
    if (ch === '\\' && i + 1 < row.length) {
      inEscape = true;
      current += ch;
      continue;
    }
    if (inEscape) {
      inEscape = false;
      current += ch;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  if (cells.length >= 3 && cells.every((c) => c.replace(/\s/g, '') === '' || c.replace(/\s/g, '').startsWith('--'))) {
    return null;
  }
  return cells.length >= 4 ? cells : null;
}

describe('EM-5: justified differences rollup', () => {
  it('every sidecar override is justified (a)', () => {
    let totalJustified = 0;
    let totalUnjustified = 0;

    for (const fixtureId of FIXTURE_IDS) {
      const sidecar = loadFixture(fixtureId).sidecar;
      const overrides = extractOverridePaths(sidecar);

      for (const o of overrides) {
        if (o.reason.startsWith('override without justification')) {
          totalUnjustified++;
          console.error(`UNJUSTIFIED: ${o.fixtureId}/${o.language}/${o.path}: ${o.reason}`);
        } else {
          totalJustified++;
        }
      }
    }

    // Every override must have a justification
    expect(totalUnjustified).toBe(0);
    console.log(`Total justified overrides: ${totalJustified}`);
    console.log(`Total overrides checked: ${totalJustified + totalUnjustified}`);
  });

  it('rollup markdown matches enumerated set (b)', () => {
    const fs = require('fs');
    const path = require('path');
    const rollupPath = path.join(__dirname, '..', '..', 'docs', 'conformance', 'justified-differences.md');
    // The rollup doc IS exported to the public repo (scripts/export-public-repo.sh:41
    // ALLOWLIST entry "docs/conformance/justified-differences.md"), so it exists in
    // both the dev repo and the public checkout. Roadmap §5 F0.2 adjudication (plan
    // task 2): fix the test/comment to match the shipped export — the export change
    // was rejected (it would remove a shipped doc for a test comment). A missing
    // rollup doc is now a hard failure, not a silent early return.
    expect(fs.existsSync(rollupPath)).toBe(true);
    const rollupContent = fs.readFileSync(rollupPath, 'utf8');

    // Parse the rollup table - extract fixtureId | override path | reason | decisionRef
    const rollupEntries: Array<{ fixtureId: string; path: string; reason: string; decisionRef: string }> = [];
    const lines = rollupContent.split('\n');
    for (const line of lines) {
      const cells = parseTableRow(line);
      if (!cells) continue;
      // Expected: [fullRow, fixtureId, path, reason, decisionRef] based on our table format
      if (cells.length >= 5) {
        const fixtureId = cells[1];
        const overridePath = cells[2];
        const reason = cells[3];
        const decisionRef = cells[4];
        if (fixtureId && fixtureId.startsWith('CF-')) {
          rollupEntries.push({ fixtureId, path: overridePath, reason, decisionRef });
        }
      }
    }

    // Now enumerate all actual overrides from sidecars
    const actualEntries: Array<{ fixtureId: string; path: string; reason: string; decisionRef: string }> = [];
    for (const fixtureId of FIXTURE_IDS) {
      const sidecar = loadFixture(fixtureId).sidecar;
      const overrides = extractOverridePaths(sidecar);
      for (const o of overrides) {
        if (!o.reason.startsWith('override without justification')) {
          if (actualEntries.some((e) => e.fixtureId === o.fixtureId && e.path === o.path)) continue;
          actualEntries.push({
            fixtureId: o.fixtureId,
            path: o.path,
            reason: o.reason,
            decisionRef: o.decisionRef,
          });
        }
      }
    }

    // Sort both for comparison
    const sortedRollup = rollupEntries.sort((a, b) =>
      `${a.fixtureId}:${a.path}`.localeCompare(`${b.fixtureId}:${b.path}`),
    );
    const sortedActual = actualEntries.sort((a, b) =>
      `${a.fixtureId}:${a.path}`.localeCompare(`${b.fixtureId}:${b.path}`),
    );

    expect(sortedRollup).toEqual(sortedActual);
    console.log(`Rollup entries: ${sortedRollup.length}`);
    console.log(`Actual entries: ${sortedActual.length}`);
    if (sortedRollup.length !== sortedActual.length) {
      console.error('MISMATCH: Rollup does not match actual enumerated set');
      // Print differences
      for (const r of sortedActual) {
        const found = sortedRollup.some((rr) => rr.fixtureId === r.fixtureId && rr.path === r.path);
        if (!found) console.error(`  MISSING from rollup: ${r.fixtureId}/${r.path}`);
      }
      for (const r of sortedRollup) {
        const found = sortedActual.some((rr) => rr.fixtureId === r.fixtureId && rr.path === r.path);
        if (!found) console.error(`  EXTRA in rollup: ${r.fixtureId}/${r.path}`);
      }
    }
  });

  it('negative mutation reports unjustified (c)', () => {
    const original = loadFixture('CF-PARAM-001').sidecar;
    const clone = JSON.parse(JSON.stringify(original));
    const removedKey = Object.keys(clone.justifiedDifferences)[0];
    delete clone.justifiedDifferences[removedKey];

    const overrides = extractOverridePaths(clone);
    const removed = overrides.find((o) => o.path === removedKey);
    expect(removed).toBeDefined();
    expect(removed!.reason.startsWith('override without justification')).toBe(true);

    const origOverrides = extractOverridePaths(original);
    const origUnjustified = origOverrides.filter((o) => o.reason.startsWith('override without justification'));
    expect(origUnjustified.length).toBe(0);
  });

  // ── NEW TESTS FOR checkJustifiedDifferences BRANCH COVERAGE ──────────────

  it('unlicensed diff → mismatch override-without-justification', () => {
    // A sidecar with a detected override path but NO justifiedDifferences entry.
    // This hits line 646/651: `if (!justified[path])` → mismatch with 'override without justification: <path>'
    const ctx: any = {
      fixtureId: 'TEST-001',
      adapterId: null,
      adapter: null,
      completeness: 'TEST',
      mismatches: [],
    };
    const sidecar: any = {
      fixtureId: 'TEST-001',
      expectedEvidenceByLanguage: {
        ts: {
          'some.path': { completeness: 'COMPLETE' },
        },
        python: {},
      },
      expectedEnvelopeByLanguage: {
        ts: {
          completeness: 'COMPLETE',
        },
        python: {},
      },
      // NO justifiedDifferences entry → will trigger the mismatch
    };
    checkJustifiedDifferences(ctx, sidecar, 'ts');
    // The function should have recorded a mismatch; check ctx.mismatches
    expect(ctx.mismatches.length).toBeGreaterThan(0);
    const m = ctx.mismatches[0];
    expect(m.diagnostics.reason).toContain('override without justification');
  });

  it('justification for non-existing override → mismatch', () => {
    // A sidecar with justifiedDifferences having a key NOT in the detected overrides set.
    // This hits line 662: `if (!detected.has(key))` → mismatch with 'justification for non-existing override: <key>'
    const ctx: any = {
      fixtureId: 'TEST-002',
      adapterId: null,
      adapter: null,
      completeness: 'TEST',
      mismatches: [],
    };
    const sidecar: any = {
      fixtureId: 'TEST-002',
      // Omit expectedEvidenceByLanguage and expectedEnvelopeByLanguage entirely so
      // overridePaths returns [] → detected set is empty.
      // Only justifiedDifferences with the fake key → line 662 fires.
      justifiedDifferences: {
        'some.never.override.path': {
          reason: 'some reason',
          decisionRef: 'some-ref',
        },
      },
    };
    checkJustifiedDifferences(ctx, sidecar, 'ts');
    // The function should have recorded a mismatch; check ctx.mismatches
    expect(ctx.mismatches.length).toBeGreaterThan(0);
    const m = ctx.mismatches[0];
    expect(m.diagnostics.reason).toContain('justification for non-existing override');
  });

  it('licensed override → 646 alternate: detected path justified → no unjustified mismatch', () => {
    // A detected override WITH a matching justifiedDifferences entry: the 646 branch
    // (!justified[path]) takes its false alternate — no 'override without justification'
    // mismatch — and 662 also stays silent because the key IS detected.
    const ctx: any = {
      fixtureId: 'TEST-003',
      adapterId: null,
      adapter: null,
      completeness: 'TEST',
      mismatches: [],
    };
    const sidecar: any = {
      fixtureId: 'TEST-003',
      shared: { completeness: 'INCOMPLETE' },
      expectedEnvelopeByLanguage: {
        // shared completeness is overridden to COMPLETE for ts: detected = {completeness}
        ts: { completeness: 'COMPLETE' },
        python: {},
      },
      // the detected override is licensed → 646 alternate taken
      justifiedDifferences: {
        completeness: {
          reason: 'ts-specific completeness expectation',
          decisionRef: 'WP2.1d',
        },
      },
    };
    // Should NOT report any mismatch: detected path is justified
    expect(() => checkJustifiedDifferences(ctx, sidecar, 'ts')).not.toThrow();
    expect(ctx.mismatches).toHaveLength(0);
  });
});
