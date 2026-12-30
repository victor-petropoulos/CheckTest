import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface DependencyEdge {
  from: string;
  to: string;
  kind: 'runtime' | 'type-only' | 're-export';
}

export interface BoundaryRule {
  sourceLayer: string;
  forbiddenTargetLayers: readonly string[];
}

export interface ExceptionEntry {
  id: string;
  source: string;
  target: string;
  kind: DependencyEdge['kind'];
  reason: string;
  reviewTrigger: string;
}

export interface ArchitectureCheckResult {
  ok: boolean;
  /** Violation messages for edges not covered by EXCEPTION_REGISTER. */
  violations: string[];
  /** Structured form of `violations` (same order). */
  violationEdges: DependencyEdge[];
  /** Edges that would violate a rule but are allowed by EXCEPTION_REGISTER. */
  exceptedEdges: DependencyEdge[];
  /** Number of unique internal src dependency edges inspected. */
  checkedEdges: number;
}

const CONCRETE_ADAPTER_LAYERS = ['adapters.python', 'adapters.typescript'] as const;

interface LayerMatcher {
  layer: string;
  /** Stems that match only themselves (subtrees fall through to later matchers). */
  exact?: readonly string[];
  /** Directory/file roots matching both the root itself and `<root>/...`. */
  tree?: readonly string[];
}

// Ordered most-specific first (e.g. adapters/contract and adapters/registry before adapters).
const LAYER_MATCHERS: readonly LayerMatcher[] = [
  { layer: 'core', tree: ['core'] },
  { layer: 'adapters.contract', exact: ['adapters/adapter'], tree: ['adapters/contract'] },
  { layer: 'adapters.registry', exact: ['adapters/registry'] },
  { layer: 'adapters.python', tree: ['adapters/python'] },
  { layer: 'adapters.typescript', tree: ['adapters/typescript'] },
  { layer: 'adapters', tree: ['adapters'] },
  { layer: 'providers', tree: ['providers'] },
  { layer: 'rules', tree: ['rules'] },
  { layer: 'reporters', tree: ['reporters'] },
  { layer: 'cli', tree: ['cli'] },
  // Composition root helpers are composition, not generic application services:
  // §15 allows composition to import concrete implementations.
  { layer: 'application.composition', tree: ['application/composition'] },
  // A-001 (ratified): baseline/ is an application-level feature.
  { layer: 'application', tree: ['application', 'baseline'] },
  { layer: 'policy', tree: ['policy'] },
  // A-002 (ratified): sandbox/gitignore/provenance/runlog are infrastructure helpers.
  {
    layer: 'infrastructure',
    exact: ['gitignore', 'provenance', 'runlog'],
    tree: ['infrastructure', 'sandbox', 'architecture'],
  },
];

function toSrcStem(filePath: string): string | undefined {
  const posix = path.posix.normalize(filePath.replace(/\\/g, '/')).replace(/^\.\//, '');
  let rel: string;
  if (posix.startsWith('src/')) {
    rel = posix.slice('src/'.length);
  } else {
    const marker = posix.indexOf('/src/');
    if (marker === -1) return undefined;
    rel = posix.slice(marker + '/src/'.length);
  }
  return rel.endsWith('.ts') ? rel.slice(0, -3) : rel;
}

function matchesTree(stem: string, roots: readonly string[]): boolean {
  return roots.some((root) => stem === root || stem.startsWith(`${root}/`));
}

/**
 * Maps a repo-relative (or absolute) src file path to its architectural layer.
 * Non-src paths (Node builtins, npm packages, files outside src/) return 'external'.
 */
export function getLayer(filePath: string): string {
  const stem = toSrcStem(filePath);
  if (stem === undefined) return 'external';
  for (const { layer, exact = [], tree = [] } of LAYER_MATCHERS) {
    if (exact.includes(stem) || matchesTree(stem, tree)) return layer;
  }
  return 'external';
}

/**
 * The 15 inter-layer rules from roadmap §15.
 * Sub-layer granularity (Q6) keeps "concrete" rules from flagging registry wiring
 * (adapters.registry -> concrete adapter) or same-package imports (python -> python).
 */
export const BOUNDARY_RULES: readonly BoundaryRule[] = [
  // 1. Core cannot import adapters.
  {
    sourceLayer: 'core',
    forbiddenTargetLayers: ['adapters.contract', 'adapters.registry', 'adapters.python', 'adapters.typescript'],
  },
  // 2. Core cannot import providers.
  { sourceLayer: 'core', forbiddenTargetLayers: ['providers'] },
  // 3. Core cannot import concrete rules.
  { sourceLayer: 'core', forbiddenTargetLayers: ['rules'] },
  // 4. Core cannot import reporters.
  { sourceLayer: 'core', forbiddenTargetLayers: ['reporters'] },
  // 5. Core cannot import CLI/application composition (plus policy per dependency-rules.md Core rules, E-04/E-05).
  {
    sourceLayer: 'core',
    forbiddenTargetLayers: ['cli', 'application', 'application.composition', 'policy'],
  },
  // 6. Adapters cannot import other concrete adapters (same-layer python->python skipped as intra-layer).
  {
    sourceLayer: 'adapters.concrete',
    forbiddenTargetLayers: [...CONCRETE_ADAPTER_LAYERS],
  },
  // 7. Adapters cannot import concrete rules.
  { sourceLayer: 'adapters', forbiddenTargetLayers: ['rules'] },
  // 8. Adapters cannot import reporters.
  { sourceLayer: 'adapters', forbiddenTargetLayers: ['reporters'] },
  // 9. Providers cannot import concrete adapters.
  {
    sourceLayer: 'providers',
    forbiddenTargetLayers: [...CONCRETE_ADAPTER_LAYERS],
  },
  // 10. Providers cannot import concrete rules.
  { sourceLayer: 'providers', forbiddenTargetLayers: ['rules'] },
  // 11. Providers cannot import reporters.
  { sourceLayer: 'providers', forbiddenTargetLayers: ['reporters'] },
  // 12. Rules cannot import adapters/providers/reporters/CLI.
  {
    sourceLayer: 'rules',
    forbiddenTargetLayers: [
      'adapters.contract',
      'adapters.registry',
      'adapters.python',
      'adapters.typescript',
      'providers',
      'reporters',
      'cli',
    ],
  },
  // 13. Reporters cannot import concrete adapters.
  {
    sourceLayer: 'reporters',
    forbiddenTargetLayers: [...CONCRETE_ADAPTER_LAYERS],
  },
  // 14. Reporters cannot import concrete rule implementations.
  { sourceLayer: 'reporters', forbiddenTargetLayers: ['rules'] },
  // 15. Generic application services cannot import concrete language implementations.
  {
    sourceLayer: 'application',
    forbiddenTargetLayers: [...CONCRETE_ADAPTER_LAYERS],
  },
];

/** Exact source/target exceptions from docs/architecture/dependency-rules.md (E-04, E-05). */
export const EXCEPTION_REGISTER: readonly ExceptionEntry[] = [
  {
    id: 'E-04',
    source: 'src/core/config.ts',
    target: 'src/policy/types.ts',
    kind: 'type-only',
    reason:
      'Core config references the policy config type (PolicyConfig). Policy is a higher-level application concern; full config assembly should move to application/configuration when config is next refactored (roadmap F-05).',
    reviewTrigger:
      'Before any change to policy-related fields in src/core/config.ts, and when the config-refactor WP lands (at which point this entry becomes removable).',
  },
  {
    id: 'E-05',
    source: 'src/core/config.ts',
    target: 'src/policy/config.ts',
    kind: 'runtime',
    reason:
      'Core config parses the policy section (parsePolicySection) and surfaces policy config errors (PolicyConfigError). Same rationale and disposition as E-04 (roadmap F-05).',
    reviewTrigger:
      'Before any change to policy parsing in src/core/config.ts, and when the config-refactor WP lands (at which point this entry becomes removable).',
  },
];

function normalizeModulePath(filePath: string): string {
  const posix = path.posix.normalize(filePath.replace(/\\/g, '/')).replace(/^\.\//, '');
  return posix.endsWith('.ts') ? posix.slice(0, -3) : posix;
}

function matchesSourceLayer(ruleSource: string, sourceLayer: string): boolean {
  if (ruleSource === 'adapters') {
    return sourceLayer === 'adapters' || sourceLayer.startsWith('adapters.');
  }
  if (ruleSource === 'adapters.concrete') {
    return (CONCRETE_ADAPTER_LAYERS as readonly string[]).includes(sourceLayer);
  }
  return ruleSource === sourceLayer;
}

function isExcepted(edge: DependencyEdge): boolean {
  const from = normalizeModulePath(edge.from);
  const to = normalizeModulePath(edge.to);
  return EXCEPTION_REGISTER.some(
    (entry) => normalizeModulePath(entry.source) === from && normalizeModulePath(entry.target) === to,
  );
}

function matchRuleViolations(edge: DependencyEdge, rules: readonly BoundaryRule[]): string[] {
  const sourceLayer = getLayer(edge.from);
  const targetLayer = getLayer(edge.to);
  // External packages/builtins and intra-layer imports (e.g. core->core, python->python) are not §15 inter-layer violations.
  if (sourceLayer === 'external' || targetLayer === 'external' || sourceLayer === targetLayer) {
    return [];
  }
  const violations: string[] = [];
  for (const rule of rules) {
    if (matchesSourceLayer(rule.sourceLayer, sourceLayer) && rule.forbiddenTargetLayers.includes(targetLayer)) {
      violations.push(
        `${edge.from} -> ${edge.to} [${edge.kind}]: layer ${sourceLayer} must not depend on ${targetLayer}`,
      );
    }
  }
  return violations;
}

export function validateDependency(edge: DependencyEdge, rules: readonly BoundaryRule[]): string[] {
  if (isExcepted(edge)) return [];
  return matchRuleViolations(edge, rules);
}

let cachedRepoRoot: string | undefined;

function findRepoRoot(): string {
  if (cachedRepoRoot) return cachedRepoRoot;
  for (const start of [__dirname, process.cwd()]) {
    let dir = path.resolve(start);
    for (;;) {
      if (fs.existsSync(path.join(dir, 'package.json')) && fs.existsSync(path.join(dir, 'src'))) {
        cachedRepoRoot = dir;
        return dir;
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  cachedRepoRoot = process.cwd();
  return cachedRepoRoot;
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listSourceFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) {
      out.push(full);
    }
  }
  return out.sort();
}

function classifyImportKind(node: ts.ImportDeclaration): DependencyEdge['kind'] {
  const clause = node.importClause;
  if (clause?.isTypeOnly) return 'type-only';
  if (
    clause &&
    !clause.name &&
    clause.namedBindings &&
    ts.isNamedImports(clause.namedBindings) &&
    clause.namedBindings.elements.length > 0 &&
    clause.namedBindings.elements.every((el) => el.isTypeOnly)
  ) {
    return 'type-only';
  }
  // Mixed imports (>=1 value specifier) are conservatively runtime (WP-07 task 1 ruling).
  return 'runtime';
}

function resolveInternalTarget(fromAbs: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.resolve(path.dirname(fromAbs), specifier);
  for (const candidate of [base, `${base}.ts`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return undefined;
}

/**
 * Scans the actual src/ tree (or `srcDir` override) and returns deterministic
 * architecture boundary results (two calls on an unchanged tree are identical).
 */
export function checkArchitectureBoundaries(srcDir?: string): ArchitectureCheckResult {
  const root = findRepoRoot();
  const scanRoot = path.resolve(srcDir ?? path.join(root, 'src'));
  const toRepoPath = (abs: string): string => {
    const rel = path.relative(root, abs);
    return (rel.startsWith('..') ? abs : rel).replace(/\\/g, '/');
  };

  const edgeMap = new Map<string, DependencyEdge>();
  for (const fileAbs of listSourceFiles(scanRoot)) {
    const sourceFile = ts.createSourceFile(fileAbs, fs.readFileSync(fileAbs, 'utf8'), ts.ScriptTarget.Latest, true);
    sourceFile.forEachChild((node) => {
      let kind: DependencyEdge['kind'] | undefined;
      let specifier: string | undefined;
      if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
        kind = classifyImportKind(node);
        specifier = node.moduleSpecifier.text;
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        kind = 're-export';
        specifier = node.moduleSpecifier.text;
      }
      if (kind === undefined || specifier === undefined) return;
      const targetAbs = resolveInternalTarget(fileAbs, specifier);
      if (!targetAbs) return; // skip external packages / Node builtins
      const edge: DependencyEdge = {
        from: toRepoPath(fileAbs),
        to: toRepoPath(targetAbs),
        kind,
      };
      edgeMap.set(`${edge.from}|${edge.to}|${edge.kind}`, edge);
    });
  }

  const edges = [...edgeMap.values()].sort(
    (a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind),
  );

  const violationEdges: DependencyEdge[] = [];
  const violations: string[] = [];
  const exceptedEdges: DependencyEdge[] = [];

  for (const edge of edges) {
    const raw = matchRuleViolations(edge, BOUNDARY_RULES);
    if (raw.length === 0) continue;
    if (isExcepted(edge)) {
      exceptedEdges.push(edge);
    } else {
      violationEdges.push(edge);
      violations.push(...raw);
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    violationEdges,
    exceptedEdges,
    checkedEdges: edges.length,
  };
}
