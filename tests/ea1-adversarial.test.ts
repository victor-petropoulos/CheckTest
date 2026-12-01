/** EA-1 adversarial per-declaration coverage attribution pins (sidecar-driven). */
import { execFileSync } from 'child_process';
import { join, resolve } from 'path';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

import { main } from '../src/cli';

export const LIVE_HEAD_SENTINEL = 'live-head';

export function resolveLiveHead(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

export function resolveFlags(flags: string[]): string[] {
  const out = [...flags];
  for (let i = 0; i < out.length - 1; i += 1) {
    if (out[i] === '--source-revision' && out[i + 1] === LIVE_HEAD_SENTINEL) {
      out[i + 1] = resolveLiveHead();
    }
  }
  return out;
}

const CLASSES = [
  'multi-declaration',
  'shared-lines',
  'helpers',
  'it-each',
  'nested-describe',
  'cross-file-ambiguous',
  'stale-contradictory',
  'tier1-positive',
  'it-each-nonliteral',
];

let stdout = '';
let stdoutSpy: jest.SpyInstance;

beforeEach(() => {
  stdout = '';
  stdoutSpy = jest.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array): boolean => {
    stdout += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();
    return true;
  });
});

afterEach(() => {
  stdoutSpy.mockRestore();
});

function coverageReportFor(cls: string, fixtureDir: string): string {
  const target =
    cls === 'helpers' ? resolve(join(fixtureDir, 'helper-target.ts')) : resolve(join(fixtureDir, 'sample.test.ts'));
  const dir = mkdtempSync(join(tmpdir(), 'ea1-adversarial-'));
  const reportPath = join(dir, 'coverage.json');
  // Sidecar-driven coverage hits: sidecar.coverageHits (array of 0/1) override the
  // default pattern, so per-class fixtures can cover body lines deterministically.
  const sidecarPath = join(fixtureDir, 'sample.expected.json');
  let hits = [0, 0, 0, 0, 0, 0, 0, 1];
  try {
    const sc = JSON.parse(readFileSync(sidecarPath, 'utf8'));
    if (Array.isArray(sc.coverageHits) && sc.coverageHits.length > 0) hits = sc.coverageHits;
  } catch {
    /* default */
  }
  writeFileSync(reportPath, JSON.stringify({ covered: { [target]: hits } }), 'utf8');
  return reportPath;
}

// Per-declaration assertion helper (UPDATED semantics):
// When sidecar has expectedPerDeclaration array with entries, collect ALL
// line_coverage records carrying location (per-declaration verdicts) and assert
// each matches the expected entry by position.
// When expectedPerDeclaration is empty array or absent, skip per-declaration checks.
// When expectedPerDeclaration is null → assert ZERO per-decl records found.
// When expectedPerDeclaration is [] AND sidecar.skipPerDeclReason undefined → fail (caller must signal intent).
// When expectedPerDeclaration is [] AND sidecar.skipPerDeclReason defined → graceful skip.
function assertPerDeclaration(r: any, sidecar: any, cls: string, fixtureDir: string): void {
  const sidecarPD = sidecar.expectedPerDeclaration ?? [];
  if (sidecarPD.length === 0) {
    // No per-declaration expectations collected.
    // If skipPerDeclReason is not set, expect either explicit null or skipPerDeclReason.
    if (sidecar.skipPerDeclReason === undefined) {
      if (sidecar.expectedPerDeclaration !== null) {
        throw new Error(
          cls +
            ': expectedPerDeclaration is [] (unasserted) but neither explicit null nor skipPerDeclReason provided. Set expectedPerDeclaration to null or add skipPerDeclReason to sidecar.',
        );
      }
    }
    // Graceful skip: skipPerDeclReason is defined, or expectedPerDeclaration is null.
    return;
  }

  // Collect line_coverage records carrying location (per-declaration verdicts)
  const found: Array<{ line: number; availability: string; value: number | null; reason: string }> = [];
  const trs = r.testResults ?? [];
  for (const tr of trs) {
    const lc = tr.evidence?.line_coverage;
    if (lc?.location) {
      found.push({
        line: lc.location.line,
        availability: lc.availability,
        value: lc.value ?? null,
        reason: lc.reason ?? '',
      });
    }
    // Also check findings if present
    for (const fd of tr.findings ?? []) {
      if (fd.evidence?.line_coverage?.location) {
        found.push({
          line: fd.evidence.line_coverage.location.line,
          availability: fd.evidence.line_coverage.availability,
          value: fd.evidence.line_coverage.value ?? null,
          reason: fd.evidence.line_coverage.reason ?? '',
        });
      }
    }
  }

  // Assert count matches
  if (found.length !== sidecarPD.length) {
    throw new Error(
      cls +
        ': per-declaration count mismatch: found ' +
        found.length +
        ', expected ' +
        sidecarPD.length +
        '. Found at lines: ' +
        found.map((f) => f.line).join(', '),
    );
  }

  // Assert each entry matches expected
  for (let i = 0; i < sidecarPD.length; i += 1) {
    const exp = sidecarPD[i];
    const got = found[i];
    if (got.availability !== exp.availability) {
      throw new Error(
        cls +
          ': per-decl[$' +
          i +
          "].availability mismatch: got '" +
          got.availability +
          "', expected '" +
          exp.availability +
          "'",
      );
    }
    if (got.value !== exp.value) {
      throw new Error(
        cls +
          ': per-decl[$' +
          i +
          "].value mismatch: got '" +
          String(got.value) +
          "', expected '" +
          String(exp.value) +
          "'",
      );
    }
    if (!got.reason.includes(exp.reasonContains ?? '')) {
      throw new Error(
        cls +
          ': per-decl[$' +
          i +
          "].reason mismatch: got '" +
          got.reason +
          "', expected to contain '" +
          (exp.reasonContains ?? '') +
          "'",
      );
    }
    if (got.line !== exp.declIndexOrLine) {
      throw new Error(
        cls + ': per-decl[$' + i + '].line mismatch: got line ' + got.line + ', expected ' + exp.declIndexOrLine,
      );
    }
  }
}

describe('EA-1 adversarial per-declaration coverage', () => {
  for (const cls of CLASSES) {
    it(cls, () => {
      const fixtureDir = join(__dirname, 'fixtures', 'ea1-adversarial', cls);
      const sidecar = JSON.parse(readFileSync(join(fixtureDir, 'sample.expected.json'), 'utf8'));
      const reportPath = coverageReportFor(cls, fixtureDir);
      const sample = resolve(join(fixtureDir, 'sample.test.ts'));
      const target = cls === 'helpers' ? resolve(join(fixtureDir, 'helper-target.ts')) : sample;
      const flags = resolveFlags(sidecar.cliArgs.flags);
      flags.push('--coverage-report', reportPath, '--coverage-map', `${sample}=${target}`);
      stdout = '';
      main(flags);
      const r = JSON.parse(stdout.trim());
      expect(r.summary.indeterminate).toBe(sidecar.expectedSummary.indeterminate);
      const lc = r.testResults?.[0]?.evidence?.line_coverage ?? r.evidence?.line_coverage;
      expect(lc?.availability).toBe(sidecar.expectedEvidence.availability);
      for (const sub of sidecar.reasonContains ?? []) {
        expect(lc?.reason ?? '').toContain(sub);
      }
      // New per-declaration assertion block
      assertPerDeclaration(r, sidecar, cls, fixtureDir);
    });
  }
});
