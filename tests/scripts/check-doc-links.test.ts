/**
 * UNIT 8 link-checker checks: extraction (fences/code spans excluded, line
 * numbers), GitHub heading slugs, gate-vs-report classification, and real-repo
 * gate determinism. Fixtures are self-contained temp dirs so the suite also
 * passes in the public mirror (which ships no internal docs).
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import {
  GATE_FILES,
  checkAdrIndex,
  checkDocs,
  checkLinks,
  checkRepoPaths,
  checkRuleCatalog,
  checkVersionFreshness,
  extractLinks,
  headingSlugs,
  run,
  slugify,
} from '../../scripts/check-doc-links';

const repoRoot = join(__dirname, '..', '..');

describe('extractLinks', () => {
  it('finds inline links and images with 1-based line numbers', () => {
    const text = ['[a](./x.md)', '', '![i](img/y.png)', '[b](https://e.com)', '[c](mailto:e@x)'].join('\n');
    expect(extractLinks(text)).toEqual([
      { target: './x.md', line: 1 },
      { target: 'img/y.png', line: 3 },
      { target: 'https://e.com', line: 4 },
      { target: 'mailto:e@x', line: 5 },
    ]);
  });

  it('excludes fenced blocks and inline code spans, preserving line numbers', () => {
    const text = [
      'real [a](one.md)', // 1
      '```bash', // 2
      '# not a heading', // 3
      '[fake](two.md)', // 4
      '```', // 5
      '`expect(x)[matcher]()`', // 6 — JS example, not a link
      'real [b](three.md)', // 7
    ].join('\n');
    expect(extractLinks(text)).toEqual([
      { target: 'one.md', line: 1 },
      { target: 'three.md', line: 7 },
    ]);
  });
});

describe('heading slugs (GitHub algorithm)', () => {
  it('slugifies punctuation, case, and spaces like GitHub', () => {
    expect(slugify('24. Evidence Strength Contract (D10)')).toBe('24-evidence-strength-contract-d10');
    expect(slugify('Supertest HTTP Assertion Chains (SP3, 2026-11-09)')).toBe(
      'supertest-http-assertion-chains-sp3-2026-11-09',
    );
    expect(slugify('Five Declaration Gaps (Each Gets Its Own Record)')).toBe(
      'five-declaration-gaps-each-gets-its-own-record',
    );
  });

  it('deduplicates repeated headings with -N suffixes and ignores fenced # lines', () => {
    const text = ['## Gap', '```bash', '# fake', '```', '## Gap', '### Gap'].join('\n');
    expect(headingSlugs(text)).toEqual(new Set(['gap', 'gap-1', 'gap-2']));
  });
});

describe('checkLinks classification', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-link-check-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('fails on a dead relative path in a gate file, naming source:line and target', () => {
    write('a.md', 'intro\n[bad](./gone.md)\n');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(1);
    expect(result.findings).toEqual([
      {
        source: 'a.md',
        line: 2,
        target: './gone.md',
        resolved: join(root, 'gone.md'),
        kind: 'dead-path',
        blocking: true,
      },
    ]);
  });

  it('passes ./links, root-relative links, images, and valid fragments', () => {
    write('a.md', '[ok](./b.md#sec) [root](/b.md) ![i](./img.png)\n');
    write('b.md', '## Sec\n');
    write('img.png', 'x');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(0);
    expect(result.findings).toEqual([]);
    expect(result.counts).toEqual([{ file: 'a.md', links: 3 }]);
  });

  it('reports dead fragments as non-blocking warnings (gate and pure anchors)', () => {
    write('a.md', '[x](./b.md#nope) [y](#also-nope)\n');
    write('b.md', '## Real\n');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(0);
    expect(result.findings.map((f) => [f.kind, f.blocking])).toEqual([
      ['dead-fragment', false],
      ['dead-fragment', false],
    ]);
  });

  it('ignores scheme links, protocol-relative, and empty targets', () => {
    write('a.md', '[h](https://x.com) [m](mailto:a@b) [p](//cdn/x) [e]()\n');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(0);
    expect(result.findings).toEqual([]);
  });

  it('lists internal-doc dead links in report mode without failing', () => {
    write('a.md', '[ok](./b.md)\n');
    write('b.md', 'x');
    write('docs/adr/x.md', '[dead](../gone.md)\n');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(0);
    expect(result.findings).toEqual([
      {
        source: join('docs', 'adr', 'x.md'),
        line: 1,
        target: '../gone.md',
        resolved: join(root, 'docs', 'gone.md'),
        kind: 'dead-path',
        blocking: false,
      },
    ]);
  });

  it('treats gate links to unshipped internal docs as warnings (public-mirror rule)', () => {
    write('a.md', '[internal](./docs/adr/gone.md) [shipped](./docs/limitations.md)\n');
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(1); // only the shipped-doc miss blocks
    expect(result.findings.map((f) => [f.target, f.blocking])).toEqual([
      ['./docs/adr/gone.md', false],
      ['./docs/limitations.md', true],
    ]);
  });

  it('fails when a gate file itself is missing', () => {
    const result = checkLinks(root, ['a.md']);
    expect(result.exitCode).toBe(1);
    expect(result.findings[0]).toMatchObject({ source: 'a.md', kind: 'missing-file', blocking: true });
  });
});

describe('real repo (dev + public mirror)', () => {
  // Clean-repo pin (9b link fix): the six pre-existing dead ../ cross-links
  // between docs/limitations.md and docs/supported-syntax.md are fixed
  // (../x.md -> ./x.md; the §14 self-ref became an in-page anchor), and the
  // dead fragment at supported-syntax.md:311 is gone (redundant second link
  // removed — #five-declaration-gaps-each-gets-its-own-record already covers
  // the never-FAIL claim). Any new dead path or fragment regresses this pin.
  it('counts every gate file and finds zero dead links or fragments', () => {
    const result = checkLinks(repoRoot);
    expect(result.counts.map((c) => c.file)).toEqual(expect.arrayContaining([...GATE_FILES]));
    const blocking = result.findings.filter((f) => f.blocking).map((f) => [f.source, f.target] as const);
    expect(blocking).toEqual([]);
    expect(result.findings.filter((f) => f.kind === 'dead-fragment')).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  it('run() prints per-file counts and a summary consistent with the exit code', () => {
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const code = run(repoRoot);
      const printed = stdout.mock.calls.map((call) => String(call[0])).join('');
      expect(printed).toContain('README.md:');
      expect(printed).toContain(code === 0 ? 'PASS' : 'FAIL');
      expect(code).toBe(checkLinks(repoRoot).exitCode);
    } finally {
      stdout.mockRestore();
    }
  });
});

describe('ADR index integrity (Layer B)', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-adr-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts a valid index with every ADR linked and every target present', () => {
    write(
      'docs/adr/README.md',
      '# ADR Index\n\n| 1 | [ADR-001](./ADR-001-a.md) | A |\n| 2 | [ADR-002](./ADR-002-b.md) | B |\n',
    );
    write('docs/adr/ADR-001-a.md', '# ADR-001\n');
    write('docs/adr/ADR-002-b.md', '# ADR-002\n');
    expect(checkAdrIndex(root)).toEqual([]);
  });

  it('flags an orphan ADR file as an error', () => {
    write('docs/adr/README.md', '# ADR Index\n\n| 1 | [ADR-001](./ADR-001-a.md) | A |\n');
    write('docs/adr/ADR-001-a.md', '# ADR-001\n');
    write('docs/adr/ADR-002-orphan.md', '# ADR-002\n');
    expect(checkAdrIndex(root)).toEqual([
      {
        check: 'adr-unindexed',
        severity: 'error',
        file: 'docs/adr/README.md',
        line: 1,
        message: 'ADR file is not indexed: ADR-002-orphan.md',
        evidence: { file: 'docs/adr/ADR-002-orphan.md' },
        suggestedAction: 'Add an index row in docs/adr/README.md linking this ADR.',
        autofix: false,
      },
    ]);
  });

  it('flags a broken ADR index link target as an error at the link line', () => {
    write(
      'docs/adr/README.md',
      '# ADR Index\n\n| 1 | [ADR-001](./ADR-001-a.md) | A |\n| 2 | [ADR-030](./ADR-030-missing.md) | B |\n',
    );
    write('docs/adr/ADR-001-a.md', '# ADR-001\n');
    expect(checkAdrIndex(root)).toEqual([
      {
        check: 'adr-index-target',
        severity: 'error',
        file: 'docs/adr/README.md',
        line: 4,
        message: 'ADR index link target does not exist: ./ADR-030-missing.md',
        evidence: { target: './ADR-030-missing.md', resolved: 'docs/adr/ADR-030-missing.md', resolved_exists: false },
        suggestedAction: 'Correct the link to the actual ADR filename.',
        autofix: false,
      },
    ]);
  });

  it('pins the real repo ADR index as clean', () => {
    expect(checkAdrIndex(repoRoot)).toEqual([]);
  });
});

describe('repo path references (Layer B)', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-path-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('warns when a referenced script or config path is missing', () => {
    write('a.md', 'Run `scripts/present.ts` then `scripts/missing.ts`.\n');
    write('scripts/present.ts', '');
    expect(checkRepoPaths(root, ['a.md'])).toEqual([
      {
        check: 'repo-path-missing',
        severity: 'warning',
        file: 'a.md',
        line: 1,
        message: 'Referenced repository path does not exist: scripts/missing.ts',
        evidence: { path: 'scripts/missing.ts', exists: false },
        suggestedAction: 'Update the reference or restore the path.',
        autofix: false,
      },
    ]);
  });

  it('passes existing config and workflow references', () => {
    write('a.md', '`package.json`, `jest.config.js`, and `.github/workflows/ci.yml`.\n');
    write('package.json', '{}');
    write('jest.config.js', '');
    write('.github/workflows/ci.yml', '');
    expect(checkRepoPaths(root, ['a.md'])).toEqual([]);
  });
});

const CATALOG_FIELDS = [
  'Purpose',
  'Applicability',
  'Required evidence',
  'Evaluation',
  'Rationale',
  'Limitations',
  'Lifecycle status',
  'Documentation reference',
];
const catalogSection = (id: string, name: string, fields: string[] = CATALOG_FIELDS): string =>
  [`## ${id} — ${name}`, '', ...fields.map((f) => `- **${f}:** value`), ''].join('\n');

describe('rule catalog consistency (Layer C)', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-catalog-'));
    write('src/cli.ts', 'function main() {\n  registerRule(CT_INT_001);\n  registerRule(CT_COV_001);\n}\n');
    write('src/rules/ct-int-001.ts', '');
    write('src/rules/ct-cov-001.ts', '');
    write('src/rules/ct-demo-001.ts', '');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('passes when catalog and README match the registry and distinguish the demo stub', () => {
    write(
      'docs/rules/catalog.md',
      `# Rule Catalog\n\n${catalogSection('CT-INT-001', 'assertion-required')}\n${catalogSection('CT-COV-001', 'coverage-observed')}\n## CT-DEMO-001 — unregistered stub, NOT a shipped rule\n\n- **Purpose:** stub\n`,
    );
    write('README.md', 'Rules: CT-INT-001 and CT-COV-001.\n');
    expect(checkRuleCatalog(root)).toEqual([]);
  });

  it('warns on a removed or renamed rule id lingering in README or catalog', () => {
    write(
      'docs/rules/catalog.md',
      `# Rule Catalog\n\n${catalogSection('CT-INT-001', 'assertion-required')}\n${catalogSection('CT-COV-001', 'coverage-observed')}\n`,
    );
    write('README.md', 'Rules:\nRemoved: CT-OLD-999.\n');
    expect(checkRuleCatalog(root)).toEqual([
      {
        check: 'rule-id-stale',
        severity: 'warning',
        file: 'README.md',
        line: 2,
        message: 'Documented rule id is not registered in src/cli.ts: CT-OLD-999',
        evidence: { ruleId: 'CT-OLD-999', registered: false },
        suggestedAction: 'Remove or update the stale rule identifier.',
        autofix: false,
      },
    ]);
  });

  it('warns when a registered rule has no catalog section', () => {
    write('docs/rules/catalog.md', `# Rule Catalog\n\n${catalogSection('CT-INT-001', 'assertion-required')}\n`);
    write('README.md', '');
    expect(checkRuleCatalog(root)).toEqual([
      {
        check: 'rule-missing-from-catalog',
        severity: 'warning',
        file: 'docs/rules/catalog.md',
        line: 1,
        message: 'Registered rule has no catalog section: CT-COV-001',
        evidence: { ruleId: 'CT-COV-001' },
        suggestedAction: 'Add a catalog entry for the registered rule.',
        autofix: false,
      },
    ]);
  });

  it('warns when a catalog entry is missing a required documentation field', () => {
    write(
      'docs/rules/catalog.md',
      `# Rule Catalog\n\n${catalogSection(
        'CT-INT-001',
        'assertion-required',
        CATALOG_FIELDS.filter((f) => f !== 'Limitations'),
      )}\n${catalogSection('CT-COV-001', 'coverage-observed')}\n`,
    );
    write('README.md', '');
    expect(checkRuleCatalog(root)).toEqual([
      {
        check: 'catalog-field-missing',
        severity: 'warning',
        file: 'docs/rules/catalog.md',
        line: 3,
        message: 'Catalog entry CT-INT-001 is missing required field: Limitations',
        evidence: { ruleId: 'CT-INT-001', field: 'Limitations' },
        suggestedAction: 'Document the missing field in the catalog entry.',
        autofix: false,
      },
    ]);
  });
});

describe('version freshness (Layer F)', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-version-'));
    write('package.json', '{"version":"2.10.1"}\n');
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('warns on an unmarked stale version citation', () => {
    write('docs/guide.md', '# Guide\nBaseline: v2.8.0\n');
    expect(checkVersionFreshness(root)).toEqual([
      {
        check: 'version-stale',
        severity: 'warning',
        file: 'docs/guide.md',
        line: 2,
        message: 'Version citation v2.8.0 differs from package version 2.10.1 and is not labeled historical.',
        evidence: { cited: '2.8.0', current: '2.10.1' },
        suggestedAction: 'Label the reference historical or update it to the current package version.',
        autofix: false,
      },
    ]);
  });

  it('exempts files carrying the WP0.2 HISTORICAL banner', () => {
    write('docs/old.md', '> **HISTORICAL** — superseded by the current plan.\n\nBaseline: v1.15.0\n');
    expect(checkVersionFreshness(root)).toEqual([]);
  });

  it('exempts date-bound capture annotations and captured-at-HEAD notes', () => {
    write('docs/captured.md', 'All commands were re-verified 2026-12-17 (package 2.8.0).\n');
    write('docs/head.md', 'Observed captured at HEAD with v2.8.0.\n');
    expect(checkVersionFreshness(root)).toEqual([]);
  });

  it('does not flag the current package version', () => {
    write('docs/current.md', 'Current version v2.10.1 and package 2.10.1.\n');
    expect(checkVersionFreshness(root)).toEqual([]);
  });

  it('separates a historical clause from an unmarked current claim on the same line', () => {
    write('docs/mixed.md', '**Baseline:** historical audit at v1.15.0. Current baseline: v1.15.3; details follow.\n');
    const issues = checkVersionFreshness(root);
    expect(issues.map((i) => [i.file, i.line, (i.evidence as { cited: string }).cited])).toEqual([
      ['docs/mixed.md', 1, '1.15.3'],
    ]);
  });

  it('scans docs/, README.md, and .agents/ but skips docs/superpowers/', () => {
    write('docs/superpowers/plan.md', 'Baseline: v1.0.0\n');
    write('.opencode/notes.md', 'Baseline: v1.0.0\n');
    write('README.md', 'Stale v1.2.3\n');
    write('.agents/skills/s/SKILL.md', 'package 2.8.0\n');
    const issues = checkVersionFreshness(root);
    expect(issues.map((i) => i.file).sort()).toEqual(['.agents/skills/s/SKILL.md', 'README.md']);
  });
});

describe('issue model and JSON output', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-issues-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const runCapture = (gate: readonly string[], options?: { json?: boolean }): { code: number; out: string } => {
    const stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
    try {
      const code = run(root, gate, options);
      return { code, out: stdout.mock.calls.map((c) => String(c[0])).join('') };
    } finally {
      stdout.mockRestore();
    }
  };

  it('emits a JSON issue array with the spec §2.5.4 shape', () => {
    write('a.md', '[bad](./gone.md)\n');
    const { code, out } = runCapture(['a.md'], { json: true });
    expect(code).toBe(1);
    const issues = JSON.parse(out) as Array<Record<string, unknown>>;
    expect(Array.isArray(issues)).toBe(true);
    expect(issues).toHaveLength(1);
    expect(Object.keys(issues[0]).sort()).toEqual([
      'autofix',
      'check',
      'evidence',
      'file',
      'line',
      'message',
      'severity',
      'suggestedAction',
    ]);
    expect(issues[0]).toMatchObject({
      check: 'link-dead-path',
      severity: 'error',
      file: 'a.md',
      line: 1,
      autofix: false,
    });
  });

  it('keeps warnings non-blocking (exit 0) while errors fail (exit 1)', () => {
    write('package.json', '{"version":"2.10.1"}\n');
    write('a.md', 'ok\n');
    write('docs/guide.md', 'Baseline: v2.8.0\n');
    expect(runCapture(['a.md']).code).toBe(0);
    const { code, out } = runCapture(['a.md'], { json: true });
    expect(code).toBe(0);
    expect(JSON.parse(out).map((i: { check: string }) => i.check)).toEqual(['version-stale']);
    write('docs/adr/README.md', '# ADR Index\n\n| 2 | [ADR-030](./ADR-030-missing.md) | B |\n');
    expect(runCapture(['a.md']).code).toBe(1);
  });

  it('orders issues deterministically by file, line, and check', () => {
    write('a.md', 'ok\n');
    write('package.json', '{"version":"2.10.1"}\n');
    write('docs/z.md', 'v1.0.0\n');
    write('docs/a.md', 'v1.1.0\nv1.2.0\n');
    const issues = checkDocs(root, ['a.md']);
    expect(issues.map((i) => [i.file, i.line])).toEqual([
      ['docs/a.md', 1],
      ['docs/a.md', 2],
      ['docs/z.md', 1],
    ]);
    expect(checkDocs(root, ['a.md'])).toEqual(issues);
  });

  it('keeps the human-readable output format and summary line', () => {
    write('a.md', 'ok\n');
    const { code, out } = runCapture(['a.md']);
    expect(code).toBe(0);
    expect(out).toContain('a.md: 0 links');
    expect(out).toContain('link-check: 1 files, 0 links, 0 blocking, 0 warnings — PASS');
    expect(out).toContain('doc-checks: 0 errors, 0 warnings, 0 info — PASS');
  });
});

describe('anchor and image validation via the issue model (Layer A)', () => {
  let root: string;
  const write = (rel: string, content: string): void => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ct-anchor-'));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('accepts valid intra-doc, cross-doc anchors and images', () => {
    write('a.md', '## Sec\n\n[x](#sec) [y](./b.md#sec) ![i](./img.png)\n');
    write('b.md', '## Sec\n');
    write('img.png', 'x');
    expect(checkDocs(root, ['a.md'])).toEqual([]);
  });

  it('reports a dead anchor as a warning issue', () => {
    write('a.md', '[x](#missing)\n');
    expect(checkDocs(root, ['a.md'])).toEqual([
      {
        check: 'link-dead-fragment',
        severity: 'warning',
        file: 'a.md',
        line: 1,
        message: expect.stringContaining('#missing'),
        evidence: { target: '#missing', resolved: 'a.md', fragment: 'missing' },
        suggestedAction: 'Correct the anchor to an existing heading slug.',
        autofix: false,
      },
    ]);
  });

  it('reports a missing image reference as an error in a gate file', () => {
    write('a.md', '![i](./missing.png)\n');
    expect(checkDocs(root, ['a.md'])).toEqual([
      expect.objectContaining({ check: 'link-dead-path', severity: 'error', file: 'a.md', line: 1, autofix: false }),
    ]);
  });

  it('reports a link escaping the repository root as an error', () => {
    write('a.md', '[out](../../outside.md)\n');
    expect(checkDocs(root, ['a.md'])).toEqual([
      expect.objectContaining({ check: 'link-escapes-repo', severity: 'error', file: 'a.md', line: 1 }),
    ]);
  });
});
