/**
 * Markdown internal-link checker (remediation plan UNIT 8).
 *
 * Gate (blocking, exit 1): every relative link in the shipped/public surface —
 * README.md, docs/limitations.md, docs/supported-syntax.md, docs/rules/catalog.md,
 * .agents/skills/using-checktest/SKILL.md (export allowlist + npm files array) —
 * must resolve on disk. Report (non-blocking): every other existing docs/**.md
 * (adr/, superpowers/, providers/, rules/, internal notes); dead links are listed
 * as WARN lines so internal drift stays visible without gating CI.
 *
 * Public-mirror rule: a dead link FROM a gate file TO a docs/** target that is
 * not one of the three shipped docs is a warning, not a failure — those targets
 * are deliberately unshipped (scripts/export-public-repo.sh allowlist), so the
 * exported CI must not fail on them (e.g. limitations.md -> providers/...).
 *
 * Fragments: the gate contract is PATH resolution ("resolves on disk", plan
 * UNIT 8 acceptance); #fragment is stripped before the disk test. Heading-slug
 * validation (GitHub slugger, ATX headings, fenced code excluded) runs for .md
 * targets in REPORT mode only — dead fragments warn, never block: the gate is
 * the shipped-surface files, and fragment defects are pinned by
 * tests/scripts/check-doc-links.test.ts. Non-.md targets: fragment not checked
 * (GitHub line anchors).
 *
 * Extraction: single-line inline links + images only (the repo has zero
 * reference-style definitions). Fenced blocks and inline code spans are stripped
 * first, preserving line numbers — JS examples like `expect(x)[matcher]()`
 * otherwise fake empty-target links. Skipped: any URL scheme (http/https/mailto),
 * protocol-relative //, empty targets. Pure #fragment targets the source file.
 * Leading '/' resolves from the repo root. Optional link titles and <> wrappers
 * are tolerated. Ceilings: no nested brackets in link text, no %XX decoding,
 * no multi-line code spans (none occur in the checked surface).
 *
 * Documentation validation layers (roadmap §2.5, WP1.4 Stage 1):
 *   - issue model (§2.5.4): legacy link findings feed `Issue[]`; `--json` emits it.
 *   - Layer A gap-fill: anchors (GitHub slugs, intra + cross doc) and images resolve;
 *     links escaping the repository root are errors. Dead fragments stay warnings
 *     (existing behavior preserved; promotion candidate, spec §2.5.5).
 *   - Layer B: ADR index integrity (docs/adr/*.md <-> docs/adr/README.md) errors;
 *     referenced scripts/ and config paths in gate files warnings (heuristic).
 *   - Layer C: documented rule inventory (docs/rules/catalog.md + README.md) vs the
 *     canonical registry derived from `registerRule(...)` calls in src/cli.ts;
 *     unregistered demo rule files (src/rules/ct-*.ts) are distinguished; stale ids
 *     and missing catalog sections/fields warn. Catalog regeneration drift stays
 *     owned by scripts/gen-rule-catalog.ts.
 *   - Layer F: stale version citations (vX.Y.Z / package versions) vs package.json
 *     version warn unless the file carries the WP0.2 HISTORICAL banner or a
 *     historical/superseded label, or the clause has a date-bound capture annotation.
 *     Scope: docs/** (excluding docs/superpowers/), README.md, .agents/**; .opencode/
 *     is excluded (noise control).
 *   - Errors fail (exit 1); warnings/info report only (exit 0) — spec §2.5.5.
 *
 * Run: `npx tsx scripts/check-doc-links.ts [--json]` (U3 convention; scripts/ is
 * outside tsconfig include). Positional args override the gate file set (scratch-file
 * failure proofs); no args = default gate set + docs report walk.
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'fs';
import { dirname, join, relative, resolve, sep } from 'path';

/** Shipped/public surface — all five exist in the dev repo AND the public mirror. */
export const GATE_FILES: readonly string[] = [
  'README.md',
  'docs/limitations.md',
  'docs/supported-syntax.md',
  'docs/rules/catalog.md',
  '.agents/skills/using-checktest/SKILL.md',
];

/** The only docs/** paths the export allowlist + npm files array ship. */
const SHIPPED_DOCS: readonly string[] = ['docs/limitations.md', 'docs/supported-syntax.md', 'docs/rules/catalog.md'];

export interface LinkRef {
  target: string;
  line: number;
}

export interface Finding {
  source: string;
  line: number;
  target: string;
  resolved: string;
  kind: 'dead-path' | 'dead-fragment' | 'missing-file' | 'escapes-repo';
  blocking: boolean;
}

export interface CheckResult {
  counts: Array<{ file: string; links: number }>;
  findings: Finding[];
  exitCode: number;
}

export type Severity = 'error' | 'warning' | 'info';

/** Machine-readable issue model (roadmap §2.5.4). */
export interface Issue {
  check: string;
  severity: Severity;
  file: string;
  line: number;
  message: string;
  evidence: Record<string, unknown>;
  suggestedAction: string;
  autofix: boolean;
}

export interface RunOptions {
  json?: boolean;
}

const toPosix = (p: string): string => p.split(sep).join('/');

/** Blank out fenced blocks and inline code spans, keeping line structure. */
function stripCode(text: string): string {
  let fence: string | null = null;
  return text
    .split('\n')
    .map((line) => {
      const m = /^\s*(`{3,}|~{3,})/.exec(line);
      if (m) {
        const char = m[1][0];
        if (fence === null) fence = char;
        else if (char === fence) fence = null;
        return '';
      }
      if (fence !== null) return '';
      return line.replace(/(`+)[^`\n]*\1/g, '');
    })
    .join('\n');
}

/** Inline links and images, with 1-based line numbers (code already stripped). */
export function extractLinks(text: string): LinkRef[] {
  const refs: LinkRef[] = [];
  const re = /!?\[[^\]\n]*\]\(([^)\n]*)\)/g;
  stripCode(text)
    .split('\n')
    .forEach((line, i) => {
      for (const m of line.matchAll(re)) refs.push({ target: m[1], line: i + 1 });
    });
  return refs;
}

/** GitHub heading slug: lowercase, drop punctuation, spaces -> hyphens. */
export function slugify(heading: string): string {
  return heading
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}\p{Pc} \-]/gu, '')
    .replace(/ /g, '-');
}

/** ATX heading slugs with GitHub duplicate -N suffixes; fenced # lines excluded. */
export function headingSlugs(text: string): Set<string> {
  const slugs = new Set<string>();
  const seen = new Map<string, number>();
  for (const line of stripCode(text).split('\n')) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) continue;
    const base = slugify(m[1]);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    slugs.add(n === 0 ? base : `${base}-${n}`);
  }
  return slugs;
}

function walkMarkdown(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkMarkdown(abs));
    else if (entry.isFile() && entry.name.endsWith('.md')) out.push(abs);
  }
  return out;
}

function checkRef(root: string, source: string, sourceAbs: string, ref: LinkRef, isGate: boolean): Finding | null {
  let target = ref.target.trim();
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
  target = target.split(/\s+/)[0]; // drop optional link title
  if (target === '' || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return null;
  const hash = target.indexOf('#');
  const pathPart = hash === -1 ? target : target.slice(0, hash);
  const fragment = hash === -1 ? '' : target.slice(hash + 1);
  const resolved =
    pathPart === ''
      ? sourceAbs
      : pathPart.startsWith('/')
        ? join(root, pathPart)
        : resolve(dirname(sourceAbs), pathPart);
  const base = { source, line: ref.line, target: ref.target, resolved };
  if (pathPart !== '' && relative(root, resolved).startsWith('..')) {
    return { ...base, kind: 'escapes-repo', blocking: true };
  }
  if (!existsSync(resolved)) {
    const rel = toPosix(relative(root, resolved));
    const internalTarget = rel.startsWith('docs/') && !SHIPPED_DOCS.includes(rel);
    return { ...base, kind: 'dead-path', blocking: isGate && !internalTarget };
  }
  if (fragment !== '' && resolved.endsWith('.md') && !headingSlugs(readFileSync(resolved, 'utf8')).has(fragment)) {
    return { ...base, kind: 'dead-fragment', blocking: false };
  }
  return null;
}

/** Check the gate set (blocking) plus every other docs/**.md (report-only). */
export function checkLinks(root: string, gateFiles: readonly string[] = GATE_FILES): CheckResult {
  const counts: CheckResult['counts'] = [];
  const findings: Finding[] = [];
  const gateSet = new Set(gateFiles.map(toPosix));
  const reportFiles = walkMarkdown(join(root, 'docs'))
    .map((abs) => toPosix(relative(root, abs)))
    .filter((file) => !gateSet.has(file))
    .sort();
  for (const file of [...gateFiles.map(toPosix), ...reportFiles]) {
    const abs = join(root, file);
    const isGate = gateSet.has(file);
    if (!existsSync(abs)) {
      if (isGate)
        findings.push({ source: file, line: 0, target: file, resolved: abs, kind: 'missing-file', blocking: true });
      continue;
    }
    const refs = extractLinks(readFileSync(abs, 'utf8'));
    counts.push({ file, links: refs.length });
    for (const ref of refs) {
      const finding = checkRef(root, file, abs, ref, isGate);
      if (finding) findings.push(finding);
    }
  }
  return { counts, findings, exitCode: findings.some((f) => f.blocking) ? 1 : 0 };
}

/** Checks produced by the legacy link pass (printed in the legacy format). */
const LEGACY_CHECKS = new Set(['link-dead-path', 'link-dead-fragment', 'gate-file-missing', 'link-escapes-repo']);

function findingToIssue(root: string, f: Finding): Issue {
  const resolvedRel = toPosix(relative(root, f.resolved));
  if (f.kind === 'missing-file') {
    return {
      check: 'gate-file-missing',
      severity: 'error',
      file: f.source,
      line: f.line,
      message: `Gate file is missing: ${f.target}`,
      evidence: { target: f.target, resolved: resolvedRel },
      suggestedAction: 'Restore the missing gate file or update GATE_FILES.',
      autofix: false,
    };
  }
  if (f.kind === 'dead-fragment') {
    const fragment = f.target.includes('#') ? f.target.slice(f.target.indexOf('#') + 1) : '';
    return {
      check: 'link-dead-fragment',
      severity: 'warning',
      file: f.source,
      line: f.line,
      message: `Anchor not found in ${resolvedRel}: #${fragment}`,
      evidence: { target: f.target, resolved: resolvedRel, fragment },
      suggestedAction: 'Correct the anchor to an existing heading slug.',
      autofix: false,
    };
  }
  if (f.kind === 'escapes-repo') {
    return {
      check: 'link-escapes-repo',
      severity: 'error',
      file: f.source,
      line: f.line,
      message: `Link escapes the repository root: ${f.target}`,
      evidence: { target: f.target, resolved: resolvedRel },
      suggestedAction: 'Point the link at a path inside the repository.',
      autofix: false,
    };
  }
  return {
    check: 'link-dead-path',
    severity: f.blocking ? 'error' : 'warning',
    file: f.source,
    line: f.line,
    message: `Link target does not exist: ${f.target}`,
    evidence: { target: f.target, resolved: resolvedRel },
    suggestedAction: f.blocking
      ? 'Correct the link to an existing file.'
      : 'Verify the link target or update the reference.',
    autofix: false,
  };
}

/** Layer B(a): every docs/adr/*.md (except README.md) is indexed; every index target resolves. */
export function checkAdrIndex(root: string): Issue[] {
  const dir = join(root, 'docs', 'adr');
  const indexRel = 'docs/adr/README.md';
  const indexAbs = join(root, indexRel);
  if (!existsSync(dir) || !existsSync(indexAbs)) return [];
  const adrFiles = readdirSync(dir)
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .sort();
  const refs = extractLinks(readFileSync(indexAbs, 'utf8'));
  const issues: Issue[] = [];
  const indexed = new Set<string>();
  for (const ref of refs) {
    let target = ref.target.trim();
    if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1);
    target = target.split(/\s+/)[0];
    if (target === '' || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) continue;
    const hash = target.indexOf('#');
    const pathPart = hash === -1 ? target : target.slice(0, hash);
    if (pathPart === '') continue;
    const resolved = pathPart.startsWith('/') ? join(root, pathPart) : resolve(dirname(indexAbs), pathPart);
    const rel = toPosix(relative(root, resolved));
    if (!rel.startsWith('docs/adr/') || !rel.endsWith('.md')) continue;
    if (!existsSync(resolved)) {
      issues.push({
        check: 'adr-index-target',
        severity: 'error',
        file: indexRel,
        line: ref.line,
        message: `ADR index link target does not exist: ${target}`,
        evidence: { target, resolved: rel, resolved_exists: false },
        suggestedAction: 'Correct the link to the actual ADR filename.',
        autofix: false,
      });
    } else {
      indexed.add(rel);
    }
  }
  for (const name of adrFiles) {
    const rel = `docs/adr/${name}`;
    if (indexed.has(rel)) continue;
    issues.push({
      check: 'adr-unindexed',
      severity: 'error',
      file: indexRel,
      line: 1,
      message: `ADR file is not indexed: ${name}`,
      evidence: { file: rel },
      suggestedAction: 'Add an index row in docs/adr/README.md linking this ADR.',
      autofix: false,
    });
  }
  return issues;
}

const CONFIG_PATH_RE =
  /^(?:scripts\/[A-Za-z0-9_./-]+\.(?:ts|js|mjs|cjs|sh)|\.github\/workflows\/[A-Za-z0-9_.-]+\.ya?ml|package\.json|jest\.config\.js|tsconfig\.json|stryker\.config\.json|\.prettierrc)$/;

/** Layer B(b): scripts/ and config files referenced in gate docs exist (heuristic, warning). */
export function checkRepoPaths(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const issues: Issue[] = [];
  for (const file of gateFiles.map(toPosix)) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const seen = new Set<string>();
    let fence: string | null = null;
    readFileSync(abs, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
        if (fenceMatch) {
          const char = fenceMatch[1][0];
          if (fence === null) fence = char;
          else if (char === fence) fence = null;
          return;
        }
        if (fence !== null) return;
        for (const m of line.matchAll(/`([^`\n]+)`/g)) {
          const token = m[1].trim().replace(/:\d+(?:-\d+)?$/, '');
          if (!CONFIG_PATH_RE.test(token) || seen.has(token)) continue;
          seen.add(token);
          if (existsSync(join(root, token))) continue;
          issues.push({
            check: 'repo-path-missing',
            severity: 'warning',
            file,
            line: i + 1,
            message: `Referenced repository path does not exist: ${token}`,
            evidence: { path: token, exists: false },
            suggestedAction: 'Update the reference or restore the path.',
            autofix: false,
          });
        }
      });
  }
  return issues;
}

const RULE_ID_RE = /\bCT-[A-Z]+-\d{3}\b/g;
const CATALOG_REQUIRED_FIELDS = [
  'Purpose',
  'Applicability',
  'Required evidence',
  'Evaluation',
  'Rationale',
  'Limitations',
  'Lifecycle status',
  'Documentation reference',
];

/** Canonical registry: registerRule calls in src/cli.ts; demo = unregistered src/rules/ct-*.ts files. */
function deriveRegistry(root: string): { production: Set<string>; demo: Set<string> } | null {
  const cliAbs = join(root, 'src', 'cli.ts');
  if (!existsSync(cliAbs)) return null;
  const production = new Set<string>();
  for (const m of readFileSync(cliAbs, 'utf8').matchAll(/registerRule\(\s*([A-Z0-9_]+)\s*\)/g)) {
    if (m[1].startsWith('CT_')) production.add(m[1].replace(/_/g, '-'));
  }
  const demo = new Set<string>();
  const rulesDir = join(root, 'src', 'rules');
  if (existsSync(rulesDir)) {
    for (const name of readdirSync(rulesDir)) {
      if (!/^ct-[a-z0-9-]+\.ts$/.test(name)) continue;
      const id = name.replace(/\.ts$/, '').toUpperCase();
      if (!production.has(id)) demo.add(id);
    }
  }
  return { production, demo };
}

/** Layer C: documented rule inventory (catalog + README) vs the registry in src/cli.ts. */
export function checkRuleCatalog(root: string): Issue[] {
  const registry = deriveRegistry(root);
  if (!registry) return [];
  const issues: Issue[] = [];
  const catalogRel = 'docs/rules/catalog.md';
  const catalogAbs = join(root, catalogRel);
  const readmeRel = 'README.md';
  const readmeAbs = join(root, readmeRel);

  for (const [rel, abs] of [
    [catalogRel, catalogAbs],
    [readmeRel, readmeAbs],
  ] as const) {
    if (!existsSync(abs)) continue;
    const reported = new Set<string>();
    readFileSync(abs, 'utf8')
      .split('\n')
      .forEach((line, i) => {
        for (const m of line.matchAll(RULE_ID_RE)) {
          const id = m[0];
          if (registry.production.has(id) || registry.demo.has(id) || reported.has(id)) continue;
          reported.add(id);
          issues.push({
            check: 'rule-id-stale',
            severity: 'warning',
            file: rel,
            line: i + 1,
            message: `Documented rule id is not registered in src/cli.ts: ${id}`,
            evidence: { ruleId: id, registered: false },
            suggestedAction: 'Remove or update the stale rule identifier.',
            autofix: false,
          });
        }
      });
  }

  if (!existsSync(catalogAbs)) return issues;
  const sections = new Map<string, { line: number; name: string; body: string[] }>();
  const tableNames = new Map<string, string>();
  let current: { id: string; line: number; name: string; body: string[] } | null = null;
  readFileSync(catalogAbs, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const h2 = /^## (CT-[A-Z]+-\d{3})\s+—\s+(.+?)\s*$/.exec(line);
      if (h2) {
        current = { id: h2[1], line: i + 1, name: h2[2], body: [] };
        sections.set(h2[1], current);
        return;
      }
      if (/^## /.test(line)) {
        current = null;
        return;
      }
      const h3 = /^### (CT-[A-Z]+-\d{3})\s+—\s+(.+?)\s*$/.exec(line);
      if (h3) {
        tableNames.set(h3[1], h3[2]);
        return;
      }
      if (current) current.body.push(line);
    });

  for (const id of [...registry.production].sort()) {
    const section = sections.get(id);
    if (!section) {
      issues.push({
        check: 'rule-missing-from-catalog',
        severity: 'warning',
        file: catalogRel,
        line: 1,
        message: `Registered rule has no catalog section: ${id}`,
        evidence: { ruleId: id },
        suggestedAction: 'Add a catalog entry for the registered rule.',
        autofix: false,
      });
      continue;
    }
    const present = new Set<string>();
    for (const line of section.body) {
      const f = /^-\s+\*\*([^*:]+):\*\*/.exec(line);
      if (f) present.add(f[1].trim());
    }
    for (const field of CATALOG_REQUIRED_FIELDS) {
      if (present.has(field)) continue;
      issues.push({
        check: 'catalog-field-missing',
        severity: 'warning',
        file: catalogRel,
        line: section.line,
        message: `Catalog entry ${id} is missing required field: ${field}`,
        evidence: { ruleId: id, field },
        suggestedAction: 'Document the missing field in the catalog entry.',
        autofix: false,
      });
    }
    const tableName = tableNames.get(id);
    if (tableName !== undefined && tableName !== section.name) {
      issues.push({
        check: 'catalog-name-mismatch',
        severity: 'warning',
        file: catalogRel,
        line: section.line,
        message: `Catalog heading names differ for ${id}: "${section.name}" vs "${tableName}"`,
        evidence: { ruleId: id, proseName: section.name, tableName },
        suggestedAction: 'Make the prose and generated section names consistent.',
        autofix: false,
      });
    }
  }
  return issues;
}

function clauseAround(line: string, index: number): string {
  const before = line.slice(0, index);
  const after = line.slice(index);
  const starts = [before.lastIndexOf('. '), before.lastIndexOf('; '), before.lastIndexOf(' | ')].filter((n) => n >= 0);
  const start = starts.length > 0 ? Math.max(...starts) + 2 : 0;
  const ends = [after.indexOf('. '), after.indexOf('; '), after.indexOf(' | ')].filter((n) => n >= 0);
  const end = index + (ends.length > 0 ? Math.min(...ends) : after.length);
  return line.slice(start, end);
}

function isHistoricalClause(clause: string): boolean {
  if (/\b(historical|superseded)\b/i.test(clause)) return true;
  if (/\b\d{4}-\d{2}-\d{2}\b/.test(clause)) return true;
  return /\b(captured|verified|re-verified|observed)\b[^.]*\b(HEAD|[0-9a-f]{7,})\b/i.test(clause);
}

const VERSION_PATTERNS: readonly RegExp[] = [
  /\bv(\d+\.\d+\.\d+)\b/g,
  /\bpackage(?:\s+version)?\s+v?(\d+\.\d+\.\d+)\b/gi,
  /\bchecktest-cli@(\d+\.\d+\.\d+)\b/g,
];

/** Layer F: stale version citations vs package.json, exempting historical labels (warning only). */
export function checkVersionFreshness(root: string): Issue[] {
  const pkgAbs = join(root, 'package.json');
  if (!existsSync(pkgAbs)) return [];
  let current: string;
  try {
    current = String(JSON.parse(readFileSync(pkgAbs, 'utf8')).version ?? '');
  } catch {
    return [];
  }
  if (!current) return [];
  const files: string[] = [];
  if (existsSync(join(root, 'README.md'))) files.push('README.md');
  for (const abs of [...walkMarkdown(join(root, 'docs')), ...walkMarkdown(join(root, '.agents'))]) {
    const rel = toPosix(relative(root, abs));
    if (rel.startsWith('docs/superpowers/')) continue; // dev-plan files: noise control (spec §2.5.2)
    files.push(rel);
  }
  files.sort();

  const issues: Issue[] = [];
  for (const rel of files) {
    const text = readFileSync(join(root, rel), 'utf8');
    if (/^>\s*\*\*HISTORICAL\*\*/m.test(text)) continue; // WP0.2 HISTORICAL banner
    if (/^\*\*Status:\*\*[^\n]*\b(superseded|historical)\b/im.test(text)) continue;
    const reported = new Set<string>();
    let fence: string | null = null;
    text.split('\n').forEach((line, i) => {
      const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fenceMatch) {
        const char = fenceMatch[1][0];
        if (fence === null) fence = char;
        else if (char === fence) fence = null;
        return;
      }
      if (fence !== null) return;
      for (const re of VERSION_PATTERNS) {
        for (const m of line.matchAll(re)) {
          const cited = m[1];
          if (cited === current) continue;
          const key = `${cited}@${i}`;
          if (reported.has(key)) continue;
          if (isHistoricalClause(clauseAround(line, m.index ?? 0))) continue;
          reported.add(key);
          issues.push({
            check: 'version-stale',
            severity: 'warning',
            file: rel,
            line: i + 1,
            message: `Version citation ${m[0]} differs from package version ${current} and is not labeled historical.`,
            evidence: { cited, current },
            suggestedAction: 'Label the reference historical or update it to the current package version.',
            autofix: false,
          });
        }
      }
    });
  }
  return issues;
}

function compareIssues(a: Issue, b: Issue): number {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1;
  if (a.line !== b.line) return a.line - b.line;
  if (a.check !== b.check) return a.check < b.check ? -1 : 1;
  if (a.message !== b.message) return a.message < b.message ? -1 : 1;
  return 0;
}

/** Run all layers and return issues sorted deterministically by file, line, check. */
export function checkDocs(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const linkResult = checkLinks(root, gateFiles);
  const issues: Issue[] = linkResult.findings.map((f) => findingToIssue(root, f));
  issues.push(...checkAdrIndex(root));
  issues.push(...checkRepoPaths(root, gateFiles));
  issues.push(...checkRuleCatalog(root));
  issues.push(...checkVersionFreshness(root));
  issues.push(...checkCliCommands(root, gateFiles));
  issues.push(...checkConfigConsistency(root, gateFiles));
  issues.push(...checkAdapterCapabilities(root));
  issues.push(...checkDocClaims(root, gateFiles));
  return issues.sort(compareIssues);
}

/** Layer D: CLI command consistency — check documented commands against dispatch switch. */
// Letter-first capture: flag tokens (`checktest --help`) are not command candidates.
const CLI_COMMAND_RE = /`checktest\s+([a-z][a-z-]*)/gi;

export function checkCliCommands(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const cliAbs = join(root, 'src', 'cli.ts');
  if (!existsSync(cliAbs)) return [];

  // Extract dispatched commands from the switch statement plus the implicit
  // `check` subcommand handled via `args[0] === 'check'` in src/cli.ts.
  const cliContent = readFileSync(cliAbs, 'utf8');
  const dispatched = new Set<string>();
  for (const m of cliContent.matchAll(/case\s+'([a-z-]+)':/g)) {
    dispatched.add(m[1]);
  }
  for (const m of cliContent.matchAll(/args\[0\]\s*===\s*'([a-z][a-z-]*)'/g)) {
    dispatched.add(m[1]);
  }

  const issues: Issue[] = [];
  for (const file of gateFiles.map(toPosix)) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    const seen = new Set<string>();
    for (const m of text.matchAll(CLI_COMMAND_RE)) {
      const cmd = m[1];
      if (seen.has(cmd)) continue;
      seen.add(cmd);
      if (!dispatched.has(cmd)) {
        issues.push({
          check: 'cli-command-unknown',
          severity: 'warning',
          file,
          line: m.index !== null ? text.slice(0, m.index).split('\n').length : 1,
          message: `Documented CLI command is not dispatched by src/cli.ts: ${cmd}`,
          evidence: { command: cmd },
          suggestedAction: 'Verify the command name or update the documentation.',
          autofix: false,
        });
      }
    }
  }
  return issues;
}

/** Layer D: config key/enum/default consistency — check docs against parser and schema. */
const CONFIG_KEY_RE = /`([a-zA-Z_][a-zA-Z0-9_]*)`/g;
const SEVERITY_ENUM = ['error', 'warning', 'info'] as const;
const BASELINE_VERSION = 1;

export function checkConfigConsistency(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const { overrideKeys, schemaVersion } = loadConfigSources(root);
  const issues: Issue[] = [];
  for (const file of gateFiles.map(toPosix)) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');
    issues.push(...checkDocumentedTopLevelKeys(text, file));
    issues.push(...checkDocumentedOverrideKeys(text, overrideKeys, file));
    issues.push(...checkSeverityEnumDoc(text, file));
    issues.push(...checkBaselineVersionDoc(text, schemaVersion, file));
    issues.push(...checkExecutionProofDefault(text, file));
    issues.push(...checkJsonBlocks(text, overrideKeys, file));
    issues.push(...checkRuleOverrideKeysLiteral(text, overrideKeys, file));
  }
  // Sort issues deterministically by file, then line (preserve original order within same line)
  return issues.sort((a, b) => {
    if (a.file !== b.file) return a.file.localeCompare(b.file);
    return a.line - b.line;
  });
}

/** Top-level keys that are valid (from config.ts parseJsonTopLevel). */
const TOP_LEVEL_KEYS: ReadonlySet<string> = new Set(['rules', 'sourceRevision', 'frameworkOverride', 'policy']);

/** Canonical sources: RULE_OVERRIDE_KEYS from the parser + baselineFormatVersion from the schema. */
function loadConfigSources(root: string): { overrideKeys: Set<string>; schemaVersion: number | null } {
  const overrideKeys = new Set<string>();
  const configTs = join(root, 'src', 'core', 'config.ts');
  if (existsSync(configTs)) {
    const match = readFileSync(configTs, 'utf8').match(/RULE_OVERRIDE_KEYS\s*=\s*\[([^\]]+)\]/);
    if (match) {
      for (const k of match[1].match(/'([^']+)'/g) || []) overrideKeys.add(k.slice(1, -1));
    }
  }
  let schemaVersion: number | null = null;
  const baselineSchema = join(root, 'schemas', 'baseline.schema.json');
  if (existsSync(baselineSchema)) {
    try {
      const schema = JSON.parse(readFileSync(baselineSchema, 'utf8'));
      if (schema.properties?.baselineFormatVersion?.const !== undefined) {
        schemaVersion = schema.properties.baselineFormatVersion.const;
      }
    } catch {
      // ignore JSON parse errors
    }
  }
  return { overrideKeys, schemaVersion };
}

/** Documented top-level key inventory vs the canonical set. */
function checkDocumentedTopLevelKeys(text: string, file: string): Issue[] {
  const m = text.match(/Top-level keys are/i);
  if (!m || m.index === undefined) return [];
  const afterPrefix = text.slice(m.index + m[0].length);
  const documented = new Set<string>();
  for (const k of afterPrefix.matchAll(/`([^`]+)`/g)) {
    if (k[1].toLowerCase() !== 'and') documented.add(k[1]);
  }
  const issues: Issue[] = [];
  for (const key of TOP_LEVEL_KEYS) {
    if (!documented.has(key)) {
      issues.push({
        check: 'config-key-undocumented',
        severity: 'warning',
        file,
        line: text.slice(0, m.index).split('\n').length,
        message: `Config key not documented: ${key}`,
        evidence: { key, scope: 'top-level' },
        suggestedAction: 'Add the key to the documentation.',
        autofix: false,
      });
    }
  }
  return issues;
}

/** Documented rule-override key inventory vs RULE_OVERRIDE_KEYS. */
function checkDocumentedOverrideKeys(text: string, overrideKeys: ReadonlySet<string>, file: string): Issue[] {
  const m = text.match(/override keys[:\s—]+/i);
  if (!m || m.index === undefined) return [];
  const afterPrefix = text.slice(m.index + m[0].length);
  const documented = new Set<string>();
  for (const k of afterPrefix.matchAll(/`([^`]+)`/g)) {
    if (k[1].toLowerCase() !== 'and') documented.add(k[1]);
  }
  const issues: Issue[] = [];
  for (const key of overrideKeys) {
    if (!documented.has(key)) {
      issues.push({
        check: 'config-key-undocumented',
        severity: 'warning',
        file,
        line: text.slice(0, m.index).split('\n').length,
        message: `Rule override key not documented: ${key}`,
        evidence: { key, scope: 'rule override' },
        suggestedAction: 'Add the key to the documentation.',
        autofix: false,
      });
    }
  }
  return issues;
}

/** Quoted severity enum vs SEVERITY_ENUM. */
function checkSeverityEnumDoc(text: string, file: string): Issue[] {
  const severityMatch = text.match(/`'error'\s*\|\s*'warning'\s*\|\s*'info'`/g);
  if (!severityMatch || SEVERITY_ENUM.every((s) => severityMatch[0].includes(s))) return [];
  return [
    {
      check: 'config-enum-invalid',
      severity: 'warning',
      file,
      line: severityMatch.index !== null ? text.slice(0, severityMatch.index).split('\n').length : 1,
      message: `Severity enum mismatch: documented value not in allowed set`,
      evidence: { value: 'invalid', allowed: SEVERITY_ENUM },
      suggestedAction: 'Correct the severity enum to error | warning | info.',
      autofix: false,
    },
  ];
}

/** Documented baselineFormatVersion vs the schema const. */
function checkBaselineVersionDoc(text: string, schemaVersion: number | null, file: string): Issue[] {
  const m = text.match(/baselineFormatVersion:\s*(\d+)/i);
  if (!m || schemaVersion === null) return [];
  const cited = parseInt(m[1], 10);
  if (cited === schemaVersion) return [];
  return [
    {
      check: 'baseline-format-version-stale',
      severity: 'warning',
      file,
      line: m.index !== null ? text.slice(0, m.index).split('\n').length : 1,
      message: `Baseline format version ${cited} differs from schema ${schemaVersion}`,
      evidence: { cited, expected: schemaVersion },
      suggestedAction: 'Update the baseline version reference or regenerate the schema.',
      autofix: false,
    },
  ];
}

/** execution_proof kill-switch default drift (canonical is ON). */
function checkExecutionProofDefault(text: string, file: string): Issue[] {
  const m = text.match(/`execution_proof`\s+kill-switch\s+default\s+(ON|OFF)/i);
  if (!m) return [];
  const documentedDefault = m[1].toUpperCase();
  if (documentedDefault === 'ON') return [];
  return [
    {
      check: 'config-default-drift',
      severity: 'warning',
      file,
      line: m.index !== null ? text.slice(0, m.index).split('\n').length : 1,
      message: `Config default drift: execution_proof documented as ${documentedDefault} but canonical is ON`,
      evidence: { key: 'execution_proof', documented: documentedDefault, canonical: 'ON' },
      suggestedAction: 'Update the documented default to ON.',
      autofix: false,
    },
  ];
}

/**
 * Unknown keys at the rule-override level of one JSON example line.
 * Only direct children of rule entries are checked, not nested keys.
 */
function checkJsonRuleKeys(line: string, lineNo: number, overrideKeys: ReadonlySet<string>, file: string): Issue[] {
  const issues: Issue[] = [];
  try {
    const parsed = JSON.parse(line);
    if (parsed.rules && typeof parsed.rules === 'object') {
      for (const ruleId of Object.keys(parsed.rules)) {
        const rule = parsed.rules[ruleId];
        if (rule && typeof rule === 'object') {
          for (const key of Object.keys(rule)) {
            if (TOP_LEVEL_KEYS.has(key)) continue; // valid at the top level
            if (overrideKeys.has(key)) continue;
            if (/^CT-[A-Z]+-\d+$/.test(key)) continue; // rule IDs, not config keys
            issues.push({
              check: 'config-key-unknown',
              severity: 'warning',
              file,
              line: lineNo,
              message: `Unknown config key in rule override: ${key}`,
              evidence: { key, scope: 'rule override' },
              suggestedAction: 'Remove the unknown key or add it to RULE_OVERRIDE_KEYS.',
              autofix: false,
            });
          }
        }
      }
    }
  } catch {
    // Not valid JSON, skip
  }
  return issues;
}

/** Invalid severity values in one JSON example line. */
function checkJsonSeverityValue(line: string, lineNo: number, file: string): Issue[] {
  const m = line.match(/"severity"\s*:\s*"([^"]+)"/);
  if (!m) return [];
  const value = m[1];
  if (SEVERITY_ENUM.includes(value as any)) return [];
  return [
    {
      check: 'config-enum-invalid',
      severity: 'warning',
      file,
      line: lineNo,
      message: `Severity enum mismatch: documented value not in allowed set`,
      evidence: { value, allowed: SEVERITY_ENUM },
      suggestedAction: 'Correct the severity enum to error | warning | info.',
      autofix: false,
    },
  ];
}

/** All ```json example blocks in one doc. */
function checkJsonBlocks(text: string, overrideKeys: ReadonlySet<string>, file: string): Issue[] {
  const issues: Issue[] = [];
  for (const m of text.matchAll(/```json\s*([\s\S]*?)```/g)) {
    // Line number is after the ```json marker (add 1 for the code fence line)
    const lineStart = text.slice(0, m.index!).split('\n').length + 1;
    const jsonLines = m[1].split('\n');
    for (let i = 0; i < jsonLines.length; i++) {
      issues.push(...checkJsonRuleKeys(jsonLines[i], lineStart + i, overrideKeys, file));
      issues.push(...checkJsonSeverityValue(jsonLines[i], lineStart + i, file));
    }
  }
  return issues;
}

/** Quoted RULE_OVERRIDE_KEYS literal in docs vs the parser set. */
function checkRuleOverrideKeysLiteral(text: string, overrideKeys: ReadonlySet<string>, file: string): Issue[] {
  const m = text.match(/RULE_OVERRIDE_KEYS\s*=\s*\[([^\]]+)\]/i);
  if (!m) return [];
  const documented = new Set<string>();
  for (const k of m[1].matchAll(/'([^']+)'/g)) documented.add(k[1]);
  const issues: Issue[] = [];
  for (const key of overrideKeys) {
    if (!documented.has(key)) {
      issues.push({
        check: 'config-key-undocumented',
        severity: 'warning',
        file,
        line: m.index !== null ? text.slice(0, m.index).split('\n').length : 1,
        message: `Rule override key not documented: ${key}`,
        evidence: { key, scope: 'rule override' },
        suggestedAction: 'Add the key to the documentation.',
        autofix: false,
      });
    }
  }
  return issues;
}

/**
 * User-facing docs: markdown shipped by scripts/export-public-repo.sh ALLOWLIST
 * (code-as-source, Stage-1 pattern) plus README.md. Capability claims matter
 * where users read them; planning/roadmap docs are out of scope.
 */
function userFacingDocs(root: string): string[] {
  const out = new Set<string>();
  const exportScript = join(root, 'scripts', 'export-public-repo.sh');
  if (existsSync(exportScript)) {
    const block = readFileSync(exportScript, 'utf8').match(/ALLOWLIST=\(([\s\S]*?)\)/);
    if (block) {
      for (const m of block[1].matchAll(/"([^"]+)"/g)) {
        const entry = m[1];
        if (entry.endsWith('.md')) {
          out.add(entry);
        } else {
          const abs = join(root, entry);
          if (existsSync(abs) && statSync(abs).isDirectory()) {
            for (const sub of walkMarkdown(abs)) out.add(toPosix(relative(root, sub)));
          }
        }
      }
    }
  }
  if (existsSync(join(root, 'README.md'))) out.add('README.md');
  return [...out].sort();
}

/** Layer E: adapter capability consistency — check matrix against declared capabilities. */
const CAPABILITY_MATRIX_RE = /\|([^|]+\|[^|]+\|[^|]+\|[^|]+\|[^|]+)\|/g;

interface AdapterCapabilities {
  tsFrameworks: Set<string>;
  tsForms: Set<string>;
  pyFrameworks: Set<string>;
  pyForms: Set<string>;
}

/** Extract SUPPORTED_FRAMEWORKS + SUPPORTED_ASSERTION_FORMS literals from one capabilities.ts. */
function readCapabilityLists(content: string, frameworks: Set<string>, forms: Set<string>): void {
  const fwMatch = content.match(/SUPPORTED_FRAMEWORKS[^\]]*\]\s*=\s*\[([^\]]+)\]/);
  if (fwMatch) {
    for (const m of fwMatch[1].matchAll(/'([^']+)'/g)) frameworks.add(m[1]);
  }
  const formMatch = content.match(/SUPPORTED_ASSERTION_FORMS[^\]]*\]\s*=\s*\[([^\]]+)\]/);
  if (formMatch) {
    for (const m of formMatch[1].matchAll(/'([^']+)'/g)) forms.add(m[1]);
  }
}

/** Read declared capabilities from both adapters' capabilities.ts. */
function loadAdapterCapabilities(root: string): AdapterCapabilities {
  const caps: AdapterCapabilities = {
    tsFrameworks: new Set<string>(),
    tsForms: new Set<string>(),
    pyFrameworks: new Set<string>(),
    pyForms: new Set<string>(),
  };
  const tsCaps = join(root, 'src', 'adapters', 'typescript', 'capabilities.ts');
  if (existsSync(tsCaps)) readCapabilityLists(readFileSync(tsCaps, 'utf8'), caps.tsFrameworks, caps.tsForms);
  const pyCaps = join(root, 'src', 'adapters', 'python', 'capabilities.ts');
  if (existsSync(pyCaps)) readCapabilityLists(readFileSync(pyCaps, 'utf8'), caps.pyFrameworks, caps.pyForms);
  return caps;
}

/** Parse a matrix table row into >= 5 cells, or null for non-data rows. */
function parseMatrixRow(line: string): string[] | null {
  if (!line.startsWith('|')) return null;
  const cells = line
    .split('|')
    .map((c) => c.trim())
    .filter((c) => c);
  return cells.length >= 5 ? cells : null;
}

/** Stale "N forms declared" count in the Grounding cell (TypeScript rows). */
function rowFormCountIssues(cells: string[], rowNum: number, caps: AdapterCapabilities): Issue[] {
  const formMatch = cells[4]?.match(/(\d+)\s+forms?\s+declared/i);
  if (!formMatch) return [];
  const cited = parseInt(formMatch[1], 10);
  if (!cells[0].includes('TypeScript') || cited === caps.tsForms.size) return [];
  return [
    {
      check: 'capability-form-count-stale',
      severity: 'warning',
      file: 'docs/adapter-capability-matrix.md',
      line: rowNum,
      message: `TypeScript adapter form count ${cited} differs from declared ${caps.tsForms.size}`,
      evidence: { adapter: 'typescript', cited, actual: caps.tsForms.size },
      suggestedAction: 'Update the matrix form count to match capabilities.ts.',
      autofix: false,
    },
  ];
}

/** Framework claims in one matrix row vs declared capabilities (TypeScript then Python). */
function rowFrameworkClaimIssues(cells: string[], rowNum: number, caps: AdapterCapabilities): Issue[] {
  const issues: Issue[] = [];
  const frameworkCell = cells[0];
  const fwMatch = frameworkCell.match(/TypeScript\s*\/\s*(\w+)/i);
  if (fwMatch) {
    const fw = fwMatch[1].toLowerCase();
    if (fw === 'any') return issues; // wildcard row: not a concrete framework
    if (!caps.tsFrameworks.has(fw)) {
      issues.push({
        check: 'capability-claimed-undeclared',
        severity: 'warning',
        file: 'docs/adapter-capability-matrix.md',
        line: rowNum,
        message: `Matrix claims framework ${fw} for TypeScript adapter but it is not declared in capabilities.ts`,
        evidence: { adapter: 'typescript', framework: fw },
        suggestedAction: 'Add the framework to SUPPORTED_FRAMEWORKS or remove the matrix row.',
        autofix: false,
      });
    }
  }
  const pyFwMatch = frameworkCell.match(/Python\s*\/\s*(\w+)/i);
  if (pyFwMatch) {
    const fw = pyFwMatch[1].toLowerCase();
    if (fw === 'any') return issues;
    if (!caps.pyFrameworks.has(fw)) {
      issues.push({
        check: 'capability-claimed-undeclared',
        severity: 'warning',
        file: 'docs/adapter-capability-matrix.md',
        line: rowNum,
        message: `Matrix claims framework ${fw} for Python adapter but it is not declared in capabilities.ts`,
        evidence: { adapter: 'python', framework: fw },
        suggestedAction: 'Add the framework to SUPPORTED_FRAMEWORKS or remove the matrix row.',
        autofix: false,
      });
    }
  }
  return issues;
}

/** Scan every matrix row. Form-count findings precede framework-claim findings (stable grouping order). */
function scanMatrixRows(lines: string[], caps: AdapterCapabilities): Issue[] {
  const formIssues: Issue[] = [];
  const claimIssues: Issue[] = [];
  for (let i = 0; i < lines.length; i++) {
    const cells = parseMatrixRow(lines[i]);
    if (!cells) continue;
    formIssues.push(...rowFormCountIssues(cells, i + 1, caps));
    claimIssues.push(...rowFrameworkClaimIssues(cells, i + 1, caps));
  }
  return [...formIssues, ...claimIssues];
}

/** Frameworks declared in capabilities.ts but missing from the matrix. */
function findMissingMatrixRows(
  lines: string[],
  frameworks: ReadonlySet<string>,
  lang: 'TypeScript' | 'Python',
): Issue[] {
  const issues: Issue[] = [];
  const adapter = lang.toLowerCase();
  const fwRe = new RegExp(`${lang}\\s*/\\s*(\\w+)`, 'i');
  for (const fw of frameworks) {
    if (fw === 'any') continue; // Skip wildcard
    const inMatrix = lines.some((line) => {
      const cells = parseMatrixRow(line);
      if (!cells) return false;
      const m = cells[0].match(fwRe);
      return m !== null && m[1].toLowerCase() === fw;
    });
    if (inMatrix) continue;
    // Find the line number where this framework should be reported
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('|') && line.includes(lang)) {
        issues.push({
          check: 'capability-matrix-missing',
          severity: 'warning',
          file: 'docs/adapter-capability-matrix.md',
          line: i + 1,
          message: `Framework ${fw} declared in ${lang} adapter but missing from matrix`,
          evidence: { adapter, framework: fw },
          suggestedAction: 'Add a matrix row for this framework.',
          autofix: false,
        });
        break;
      }
    }
  }
  return issues;
}

/** Generic disabled-test claims on one document's lines, without a Python limitation note. */
function disabledTestClaimIssues(rel: string, content: string): Issue[] {
  const issues: Issue[] = [];
  const lines = content.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/(disabled[- ]?test|skip.*detection|skip semantics)/i.test(line) && !/(Python|pytest|unittest)/i.test(line)) {
      issues.push({
        check: 'python-limitation-claim',
        severity: 'warning',
        file: rel,
        line: i + 1,
        message: 'Generic claim about disabled-test detection without Python limitation note',
        evidence: { pattern: 'disabled-test-detection', matched: line.trim() },
        suggestedAction: 'Add a note about Python skip/ignore limitations.',
        autofix: false,
      });
    }
  }
  return issues;
}

/** Scan user-facing docs (export allowlist + README); HISTORICAL-labeled docs are exempt. */
function scanUserFacingClaims(root: string): Issue[] {
  const issues: Issue[] = [];
  for (const rel of userFacingDocs(root)) {
    const abs = join(root, rel);
    if (!existsSync(abs)) continue;
    const content = readFileSync(abs, 'utf8');
    if (/^>\s*\*\*HISTORICAL\*\*/m.test(content)) continue; // WP0.2 HISTORICAL banner
    if (/^\*\*Status:\*\*[^\n]*\b(superseded|historical)\b/im.test(content)) continue;
    issues.push(...disabledTestClaimIssues(rel, content));
  }
  return issues;
}

/** Scan gate files (all user-facing) for disabled-test claims. */
function scanGateFileClaims(root: string, gateFiles: readonly string[]): Issue[] {
  const issues: Issue[] = [];
  for (const file of gateFiles.map(toPosix)) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    issues.push(...disabledTestClaimIssues(file, readFileSync(abs, 'utf8')));
  }
  return issues;
}

export function checkAdapterCapabilities(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const caps = loadAdapterCapabilities(root);
  const matrixPath = join(root, 'docs', 'adapter-capability-matrix.md');
  const lines = (existsSync(matrixPath) ? readFileSync(matrixPath, 'utf8') : '').split('\n');
  // Deterministic emission order: form-count findings first, then framework claims
  // in matrix row order, missing-row findings (TypeScript then Python), then
  // user-facing doc claims, then gate-file claims (no re-sort — grouping order
  // is the stable order).
  return [
    ...scanMatrixRows(lines, caps),
    ...findMissingMatrixRows(lines, caps.tsFrameworks, 'TypeScript'),
    ...findMissingMatrixRows(lines, caps.pyFrameworks, 'Python'),
    ...scanUserFacingClaims(root),
    ...scanGateFileClaims(root, gateFiles),
  ];
}

/** Layer G: documentation claims that need human review. */
const CLAIM_PATTERNS: Record<string, { pattern: RegExp; description: string }> = {
  'flaky-test-identification': {
    pattern: /\bidentifies?\s+flaky\s+tests?\b/i,
    description: 'flaky-test-identification',
  },
  'all-frameworks-covered': {
    pattern: /\ball\s+supported\s+frameworks?\s+are\s+covered\b/i,
    description: 'all-frameworks-covered',
  },
  'duplicate-assertions': {
    pattern: /\bdetects?\s+duplicate\s+assertions?\b/i,
    description: 'duplicate-assertions',
  },
  'skip-semantics': {
    pattern: /\b(fully\s+)?supports?\s+skip\s+semantics?\b/i,
    description: 'skip-semantics',
  },
  'recommended-workflow': {
    pattern: /\bthis\s+command\s+is\s+the\s+recommended\s+workflow\b/i,
    description: 'recommended-workflow',
  },
};

export function checkDocClaims(root: string, gateFiles: readonly string[] = GATE_FILES): Issue[] {
  const issues: Issue[] = [];

  for (const file of gateFiles.map(toPosix)) {
    const abs = join(root, file);
    if (!existsSync(abs)) continue;
    const text = readFileSync(abs, 'utf8');

    for (const [patternId, { pattern, description }] of Object.entries(CLAIM_PATTERNS)) {
      for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags + 'g'))) {
        const lineNum = text.slice(0, m.index!).split('\n').length;
        issues.push({
          check: 'claim-needs-review',
          severity: 'warning',
          file,
          line: lineNum,
          message: `Claim needs human review (${description}): ${m[0]}`,
          evidence: { pattern: patternId, matched: m[0] },
          suggestedAction:
            'Manually verify the claim against adapter capabilities (docs/development-path.md Documentation maintenance checklist).',
          autofix: false,
        });
      }
    }
  }

  return issues;
}

/** Print per-file counts + findings + summary; return the process exit code. */
export function run(root: string, gateFiles?: readonly string[], options: RunOptions = {}): number {
  const result = checkLinks(root, gateFiles);
  const issues = checkDocs(root, gateFiles);
  const newIssues = issues.filter((i) => !LEGACY_CHECKS.has(i.check));
  const errors = newIssues.filter((i) => i.severity === 'error').length;
  const warnings = newIssues.filter((i) => i.severity === 'warning').length;
  const infos = newIssues.filter((i) => i.severity === 'info').length;
  const exitCode = result.exitCode === 1 || errors > 0 ? 1 : 0;
  if (options.json) {
    process.stdout.write(`${JSON.stringify(issues, null, 2)}\n`);
    return exitCode;
  }
  for (const c of result.counts) process.stdout.write(`${c.file}: ${c.links} links\n`);
  for (const f of result.findings) {
    const detail = f.kind === 'missing-file' ? 'gate file missing' : `${f.kind} -> ${f.resolved}`;
    process.stdout.write(`${f.blocking ? 'DEAD' : 'WARN'} ${f.source}:${f.line} [${f.target}] ${detail}\n`);
  }
  const blocking = result.findings.filter((f) => f.blocking).length;
  const total = result.counts.reduce((n, c) => n + c.links, 0);
  process.stdout.write(
    `link-check: ${result.counts.length} files, ${total} links, ${blocking} blocking, ${result.findings.length - blocking} warnings — ${result.exitCode === 0 ? 'PASS' : 'FAIL'}\n`,
  );
  for (const issue of newIssues) {
    const label = issue.severity === 'error' ? 'ERROR' : issue.severity === 'warning' ? 'WARN' : 'INFO';
    process.stdout.write(
      `${label} ${issue.file}:${issue.line} [${issue.check}] ${issue.message} — suggested: ${issue.suggestedAction}\n`,
    );
  }
  process.stdout.write(
    `doc-checks: ${errors} errors, ${warnings} warnings, ${infos} info — ${errors > 0 ? 'FAIL' : 'PASS'}\n`,
  );
  return exitCode;
}

if (require.main === module) {
  const root = join(__dirname, '..');
  const raw = process.argv.slice(2);
  const json = raw.includes('--json');
  const args = raw.filter((a) => a !== '--json').map((a) => toPosix(relative(root, resolve(process.cwd(), a))));
  process.exitCode = run(root, args.length > 0 ? args : undefined, { json });
}
