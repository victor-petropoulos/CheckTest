import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { runIdentity } from './reporters/json';

export type DecidedBy = 'flag' | 'manifest' | 'extension' | 'unsupported';

export interface ProvenanceManifest {
  checktest_version: string;
  timestamp: string;
  command: string;
  input: { file: string; sha256: string; size_bytes: number };
  adapter: string;
  decidedBy: DecidedBy;
  manifestFramework?: string;
  rules: string[];
  external_evidence: {
    coverage_report: { path: string; sha256: string; source_revision: string } | null;
    mutation_report: { path: string; sha256: string; source_revision: string } | null;
    /**
     * ADR-049 (T5): the external Jest `--json` input. PRESENT-ONLY — the key is
     * omitted when no `--jest-report` was supplied (the advisory flaky signal is
     * itself present-only, so there is nothing to record).
     */
    jest_report?: { path: string; sha256: string; source_revision: string };
  };
  exit_code: number;
  report_file: string | null;
  run_identity: { id: string; revPinned: boolean };
  config?: ProvenanceConfig;
}

/** Parsed CLI/config values fed to `buildProvenanceManifest`; absent means defaulted. */
export interface ProvenanceConfigInput {
  type?: string;
  format?: string;
  ruleExplicit?: boolean;
  adapter?: string;
  coverageMap?: string[];
  perTestRun?: boolean;
  perDeclarationCoverage?: boolean;
  sourceRevision?: string;
  configSourceRevision?: string;
  configPath?: string;
}

/** Explicit-provided knobs only. Absent key = CLI default; config overrides are not dumped. */
export interface ProvenanceConfig {
  type?: string;
  format?: string;
  rules_explicit?: boolean;
  adapter_requested?: string;
  coverage_map?: string[];
  per_test_run?: boolean;
  per_declaration_coverage?: boolean;
  config_path?: string;
  config_source_revision?: string;
}

export interface BuildProvenanceOptions {
  testPath: string;
  rules: string[];
  adapter: string;
  decidedBy: DecidedBy;
  manifestFramework?: string;
  coverageReportPath?: string;
  mutationReportPath?: string;
  coverageSourceRevision?: string;
  mutationSourceRevision?: string;
  /** ADR-049 (T5): external Jest --json report and its declared revision, present-only. */
  jestReportPath?: string;
  jestSourceRevision?: string;
  /** Exact wire revision from the serialized analysis. `null` = wire had none. */
  runIdentityRevision?: string | null;
  exitCode: number;
  reportFilePath?: string | null;
  command?: string;
  config?: ProvenanceConfigInput;
}

/**
 * Secret-safe command scrub (provenance contract §2.7, C13): values of
 * secret-like flag arguments and NAME=value-style tokens become `[REDACTED]`.
 * Environment variables are never recorded anywhere in the manifest.
 */
const SECRET_FLAG_WORDS =
  /(?:^|[-_])(?:secret|secrets|token|tokens|password|passwd|pass|api[-_]?key|apikey|credential|credentials|auth|authorization|private[-_]?key)(?:$|[-_])/i;

function isSecretFlag(token: string): boolean {
  return token.startsWith('-') && SECRET_FLAG_WORDS.test(token.replace(/^-+/, ''));
}

function isAssignmentName(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(token);
}

export function scrubCommand(command: string): string {
  if (command === '') return '';
  const parts = command.split(/(\s+)/);
  let redactNext = false;
  const out = parts.map((part) => {
    if (part === '' || /^\s+$/.test(part)) return part;
    if (redactNext) {
      redactNext = false;
      return '[REDACTED]';
    }
    const eq = part.indexOf('=');
    if (eq > 0) {
      const name = part.slice(0, eq);
      if (isAssignmentName(name) || isSecretFlag(name)) {
        return `${name}=[REDACTED]`;
      }
      return part;
    }
    if (isSecretFlag(part)) {
      redactNext = true;
      return part;
    }
    return part;
  });
  return out.join('');
}

export function hashFile(path: string): string {
  const data = readFileSync(path);
  return createHash('sha256').update(data).digest('hex');
}

function readVersion(): string {
  const candidates = [join(__dirname, '..', 'package.json'), join(__dirname, '..', '..', 'package.json')];
  for (const candidate of candidates) {
    try {
      const pkg = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: string };
      if (pkg.version) return pkg.version;
    } catch {
      // try next candidate
    }
  }
  throw new Error('checktest: could not locate package.json to read version');
}

/** CLI defaults live in parseArgs (src/cli.ts); skip them so capture is explicit-only. */
function buildConfigCapture(input: ProvenanceConfigInput | undefined): ProvenanceConfig | undefined {
  if (input === undefined) return undefined;
  const capture: ProvenanceConfig = {
    ...(input.type !== undefined && input.type !== 'UNKNOWN' ? { type: input.type } : {}),
    ...(input.format !== undefined && input.format !== 'json' ? { format: input.format } : {}),
    ...(input.ruleExplicit === true ? { rules_explicit: true } : {}),
    ...(input.adapter !== undefined ? { adapter_requested: input.adapter } : {}),
    ...(input.coverageMap !== undefined && input.coverageMap.length > 0 ? { coverage_map: input.coverageMap } : {}),
    ...(input.perTestRun === true ? { per_test_run: true } : {}),
    ...(input.perDeclarationCoverage === true ? { per_declaration_coverage: true } : {}),
    ...(input.configPath !== undefined ? { config_path: input.configPath } : {}),
    // Flag revision is already in external_evidence; record config fallback only.
    ...(input.sourceRevision === undefined && input.configSourceRevision !== undefined
      ? { config_source_revision: input.configSourceRevision }
      : {}),
  };
  return Object.keys(capture).length > 0 ? capture : undefined;
}

export function buildProvenanceManifest(opts: BuildProvenanceOptions): ProvenanceManifest {
  const inputSize = statSync(opts.testPath).size;
  const inputSha = hashFile(opts.testPath);

  let coverage: { path: string; sha256: string; source_revision: string } | null = null;
  if (opts.coverageReportPath) {
    coverage = {
      path: opts.coverageReportPath,
      sha256: hashFile(opts.coverageReportPath),
      source_revision: opts.coverageSourceRevision ?? '',
    };
  }

  let mutation: { path: string; sha256: string; source_revision: string } | null = null;
  if (opts.mutationReportPath) {
    mutation = {
      path: opts.mutationReportPath,
      sha256: hashFile(opts.mutationReportPath),
      source_revision: opts.mutationSourceRevision ?? '',
    };
  }

  const config = buildConfigCapture(opts.config);

  let jest: { path: string; sha256: string; source_revision: string } | undefined;
  if (opts.jestReportPath) {
    jest = {
      path: opts.jestReportPath,
      sha256: hashFile(opts.jestReportPath),
      source_revision: opts.jestSourceRevision ?? '',
    };
  }

  return {
    checktest_version: readVersion(),
    timestamp: new Date().toISOString(),
    command: scrubCommand(opts.command ?? ''),
    input: { file: opts.testPath, sha256: inputSha, size_bytes: inputSize },
    adapter: opts.adapter,
    decidedBy: opts.decidedBy,
    ...(opts.manifestFramework !== undefined ? { manifestFramework: opts.manifestFramework } : {}),
    rules: opts.rules,
    external_evidence: {
      coverage_report: coverage,
      mutation_report: mutation,
      ...(jest !== undefined ? { jest_report: jest } : {}),
    },
    exit_code: opts.exitCode,
    report_file: opts.reportFilePath ?? null,
    // The CLI passes the revision toJson actually read; `null` means absent there.
    // Direct builder callers without that input keep the legacy revision path.
    run_identity: runIdentity(
      [opts.testPath],
      opts.rules,
      opts.runIdentityRevision === undefined ? opts.coverageSourceRevision : (opts.runIdentityRevision ?? undefined),
    ),
    ...(config !== undefined ? { config } : {}),
  };
}

export function writeProvenanceManifest(path: string, manifest: ProvenanceManifest): void {
  const tmp = path + '.tmp.' + process.pid;
  try {
    writeFileSync(tmp, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    renameSync(tmp, path);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`failed to write provenance manifest at ${path}: ${msg}`);
  }
}
