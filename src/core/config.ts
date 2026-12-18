/**
 * Config layer (SP4.1, task 18). Explicit --config path only — no implicit
 * discovery. The config may change per-rule thresholds, severity and enabled
 * flags; it must NEVER change evidence semantics (roadmap:1213-1215).
 */
import { readFileSync } from 'fs';

import { RuleMetadata } from './rule';
import { parsePolicySection, PolicyConfigError } from '../policy/config';
import type { PolicyConfig } from '../policy/types';

export class UsageError extends Error {}

export interface ConfigThresholds {
  passAtLeast?: number;
  failAtMost?: number;
}

export interface ConfigRuleOverride {
  enabled?: boolean;
  thresholds?: ConfigThresholds;
  severity?: 'error' | 'warning' | 'info';
  /**
   * ADR-048 §8 / council Q4 — execution-proof adjudication kill-switch
   * (default ON). `false` ignores any `execution_proof` evidence and restores the
   * rule's legacy verdicts; see RuleMetadata.execution_proof.
   */
  execution_proof?: boolean;
  /**
   * ADR-050 — mock-interception-unverified kill-switch (default ON).
   * `false` makes CT-INT-005 emit PASS for all scopes (ignores the mock_interception_unverified signal); see RuleMetadata.mock_dependency_flag.
   */
  mock_dependency_flag?: boolean;
}

export interface CheckTestConfig {
  rules: Record<string, ConfigRuleOverride>;
  /** Declared revision the coverage report was produced against (input
   * selection, NOT evidence semantics — §21 of the spec). */
  sourceRevision?: string;
  /**
   * §10 declared per-file framework override (P2-12): a DECLARED framework
   * identity, supplied without a heuristic. Shape-validated here (string,
   * like `sourceRevision`); the supported-framework vocabulary is adapter-owned
   * and fail-closed at the collector, not in core (ADR-033 ruling #11).
   * The explicit `--framework` CLI flag beats this key.
   */
  frameworkOverride?: string;
  /**
   * Policy contract v1 optional top-level `policy` key (docs/policy-contract.md
   * §5; ADR-054). Absent on both the file and this object = no policy layer;
   * the CLI behaves exactly as before.
   */
  policy?: PolicyConfig;
}

const RULE_OVERRIDE_KEYS = ['enabled', 'thresholds', 'severity', 'execution_proof', 'mock_dependency_flag'] as const;
const THRESHOLD_KEYS = ['passAtLeast', 'failAtMost'] as const;
const VALID_SEVERITIES = ['error', 'warning', 'info'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseConfig(
  raw: string,
  knownRuleIds: readonly string[],
  localDecisionRuleIds: readonly string[] = [],
  thresholdsInertRuleIds: readonly string[] = [],
): CheckTestConfig {
  const parsed = parseJsonTopLevel(raw);
  const rules = readRulesSection(parsed);
  const known = new Set(knownRuleIds);
  const result = parseAllRules(rules, known, localDecisionRuleIds, thresholdsInertRuleIds);
  const config: CheckTestConfig = { rules: result };
  if (parsed.sourceRevision !== undefined) {
    config.sourceRevision = parsed.sourceRevision as string;
  }
  if (parsed.frameworkOverride !== undefined) {
    config.frameworkOverride = parsed.frameworkOverride as string;
  }
  if (parsed.policy !== undefined) {
    try {
      config.policy = parsePolicySection(parsed.policy, knownRuleIds);
    } catch (error) {
      if (error instanceof PolicyConfigError) throw new UsageError(error.message);
      throw error;
    }
  }
  return config;
}

function parseJsonTopLevel(raw: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new UsageError('invalid --config: file is not valid JSON');
  }
  if (!isRecord(parsed)) {
    throw new UsageError('invalid --config: top level must be a JSON object');
  }
  for (const key of Object.keys(parsed)) {
    if (key !== 'rules' && key !== 'sourceRevision' && key !== 'frameworkOverride' && key !== 'policy') {
      throw new UsageError(`invalid --config: unknown top-level key '${key}'`);
    }
  }
  if (parsed.sourceRevision !== undefined && typeof parsed.sourceRevision !== 'string') {
    throw new UsageError(`invalid --config: 'sourceRevision' must be a string`);
  }
  if (parsed.frameworkOverride !== undefined && typeof parsed.frameworkOverride !== 'string') {
    throw new UsageError(`invalid --config: 'frameworkOverride' must be a string`);
  }
  return parsed;
}

function readRulesSection(parsed: Record<string, unknown>): Record<string, unknown> {
  const rulesRaw = parsed.rules;
  if (rulesRaw === undefined) return {};
  if (!isRecord(rulesRaw)) {
    throw new UsageError('invalid --config: "rules" must be an object');
  }
  return rulesRaw;
}

function parseAllRules(
  rules: Record<string, unknown>,
  known: Set<string>,
  localDecisionIds: readonly string[] = [],
  thresholdsInertIds: readonly string[] = [],
): Record<string, ConfigRuleOverride> {
  const result: Record<string, ConfigRuleOverride> = {};
  for (const [ruleId, rawOverride] of Object.entries(rules)) {
    if (!known.has(ruleId)) {
      throw new UsageError(`invalid --config: unknown rule id '${ruleId}'`);
    }
    result[ruleId] = parseRuleOverride(ruleId, rawOverride, localDecisionIds, thresholdsInertIds);
  }
  return result;
}

function parseRuleOverride(
  ruleId: string,
  rawOverride: unknown,
  localDecisionIds: readonly string[] = [],
  thresholdsInertIds: readonly string[] = [],
): ConfigRuleOverride {
  if (!isRecord(rawOverride)) {
    throw new UsageError(`invalid --config: override for '${ruleId}' must be an object`);
  }
  validateOverrideKeys(ruleId, rawOverride);
  if (rawOverride.thresholds !== undefined) {
    if (localDecisionIds.includes(ruleId)) {
      throw new UsageError(`invalid --config: 'thresholds' is not configurable for local-decision rule '${ruleId}'`);
    }
    if (thresholdsInertIds.includes(ruleId)) {
      throw new UsageError(
        `invalid --config: thresholds are not configurable for rule '${ruleId}': its thresholds are inert`,
      );
    }
  }
  const override: ConfigRuleOverride = {};
  if (rawOverride.enabled !== undefined) {
    override.enabled = parseEnabled(ruleId, rawOverride.enabled);
  }
  if (rawOverride.thresholds !== undefined) {
    override.thresholds = parseThresholds(ruleId, rawOverride.thresholds);
  }
  if (rawOverride.severity !== undefined) {
    override.severity = parseSeverity(ruleId, rawOverride.severity);
  }
  if (rawOverride.execution_proof !== undefined) {
    override.execution_proof = parseExecutionProof(ruleId, rawOverride.execution_proof);
  }
  if (rawOverride.mock_dependency_flag !== undefined) {
    override.mock_dependency_flag = parseMockDependencyFlag(ruleId, rawOverride.mock_dependency_flag);
  }
  return override;
}

function validateOverrideKeys(ruleId: string, rawOverride: Record<string, unknown>): void {
  for (const key of Object.keys(rawOverride)) {
    if (!RULE_OVERRIDE_KEYS.includes(key as (typeof RULE_OVERRIDE_KEYS)[number])) {
      throw new UsageError(`invalid --config: unknown key '${key}' for rule '${ruleId}'`);
    }
  }
}

function parseEnabled(ruleId: string, value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new UsageError(`invalid --config: 'enabled' for '${ruleId}' must be a boolean`);
  }
  return value;
}

/** ADR-048 §8 — the execution-proof adjudication kill-switch (default ON). */
function parseExecutionProof(ruleId: string, value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new UsageError(`invalid --config: 'execution_proof' for '${ruleId}' must be a boolean`);
  }
  return value;
}

/** ADR-050 — the mock-interception-unverified kill-switch (default ON). */
function parseMockDependencyFlag(ruleId: string, value: unknown): boolean {
  if (typeof value !== 'boolean') {
    throw new UsageError(`invalid --config: 'mock_dependency_flag' for '${ruleId}' must be a boolean`);
  }
  return value;
}

function parseSeverity(ruleId: string, value: unknown): ConfigRuleOverride['severity'] {
  if (typeof value !== 'string' || !VALID_SEVERITIES.includes(value as any)) {
    throw new UsageError(`invalid --config: 'severity' for '${ruleId}' must be error|warning|info`);
  }
  return value as ConfigRuleOverride['severity'];
}

function parseThresholds(ruleId: string, thresholdsRaw: unknown): ConfigThresholds {
  if (!isRecord(thresholdsRaw)) {
    throw new UsageError(`invalid --config: 'thresholds' for '${ruleId}' must be an object`);
  }
  validateThresholdKeys(ruleId, thresholdsRaw);
  const thresholds: ConfigThresholds = {};
  if (thresholdsRaw.passAtLeast !== undefined) {
    thresholds.passAtLeast = parseFiniteThreshold(ruleId, 'passAtLeast', thresholdsRaw.passAtLeast);
  }
  if (thresholdsRaw.failAtMost !== undefined) {
    thresholds.failAtMost = parseFiniteThreshold(ruleId, 'failAtMost', thresholdsRaw.failAtMost);
  }
  assertThresholdOrder(ruleId, thresholds);
  return thresholds;
}

function validateThresholdKeys(ruleId: string, thresholdsRaw: Record<string, unknown>): void {
  for (const key of Object.keys(thresholdsRaw)) {
    if (!THRESHOLD_KEYS.includes(key as (typeof THRESHOLD_KEYS)[number])) {
      throw new UsageError(`invalid --config: unknown threshold '${key}' for rule '${ruleId}'`);
    }
  }
}

function parseFiniteThreshold(ruleId: string, field: string, value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UsageError(`invalid --config: '${field}' for '${ruleId}' must be a finite number`);
  }
  return value;
}

function assertThresholdOrder(ruleId: string, thresholds: ConfigThresholds): void {
  if (
    thresholds.passAtLeast !== undefined &&
    thresholds.failAtMost !== undefined &&
    !(thresholds.passAtLeast > thresholds.failAtMost)
  ) {
    throw new UsageError(`invalid --config: thresholds for '${ruleId}' must have passAtLeast > failAtMost`);
  }
}

export function loadConfig(
  path: string,
  knownRuleIds: readonly string[],
  localDecisionRuleIds: readonly string[] = [],
  thresholdsInertRuleIds: readonly string[] = [],
): CheckTestConfig {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    throw new UsageError(`missing or unreadable --config '${path}'`);
  }
  return parseConfig(raw, knownRuleIds, localDecisionRuleIds, thresholdsInertRuleIds);
}

/** Reject a non-boolean optional override field. */
function assertOptionalBooleanOverride(ruleId: string, name: string, value: unknown): void {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new UsageError(`invalid config overrides for '${ruleId}': ${name} must be a boolean`);
  }
}

/** Reject an optional severity override outside error|warning|info. */
function assertOptionalSeverityOverride(ruleId: string, value: unknown): void {
  if (value !== undefined && !VALID_SEVERITIES.includes(value as any)) {
    throw new UsageError(`invalid config overrides for '${ruleId}': severity must be error|warning|info`);
  }
}

/** Reject an override threshold key the rule contract does not declare. */
function assertOverrideThresholdKeys(ruleId: string, thresholds: ConfigThresholds): void {
  for (const k of Object.keys(thresholds)) {
    if (!THRESHOLD_KEYS.includes(k as (typeof THRESHOLD_KEYS)[number])) {
      throw new UsageError(`invalid config overrides for '${ruleId}': unknown threshold '${k}'`);
    }
  }
}

/** Resolve the passAtLeast override, validating finiteness when present. */
function resolvePassAtLeastOverride(rule: RuleMetadata, thresholds: ConfigThresholds): number {
  const value = thresholds.passAtLeast;
  if (value === undefined) {
    return rule.evaluation.pass_at_least;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UsageError(`invalid config overrides for '${rule.id}': passAtLeast must be finite`);
  }
  return value;
}

/** Resolve the failAtMost override, validating finiteness when present. */
function resolveFailAtMostOverride(rule: RuleMetadata, thresholds: ConfigThresholds): number {
  const value = thresholds.failAtMost;
  if (value === undefined) {
    return rule.evaluation.fail_at_most;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new UsageError(`invalid config overrides for '${rule.id}': failAtMost must be finite`);
  }
  return value;
}

/** Enforce the strict pass > fail ordering after overrides resolve. */
function assertPassAboveFail(ruleId: string, pass: number, fail: number): void {
  if (!(pass > fail)) {
    throw new UsageError(
      `invalid config overrides for '${ruleId}': passAtLeast (${pass}) must be greater than failAtMost (${fail})`,
    );
  }
}

/** The override severity when declared, else the rule's own severity. */
function resolveSeverityOverride(rule: RuleMetadata, overrides: ConfigRuleOverride): RuleMetadata['severity'] {
  return overrides.severity === undefined ? rule.severity : overrides.severity;
}

/** The execution_proof patch to spread onto the rule when the override declares it. */
function executionProofOverride(overrides: ConfigRuleOverride): Partial<RuleMetadata> {
  return overrides.execution_proof !== undefined ? { execution_proof: overrides.execution_proof } : {};
}

/** The mock_dependency_flag patch to spread onto the rule when the override declares it. */
function mockDependencyFlagOverride(overrides: ConfigRuleOverride): Partial<RuleMetadata> {
  return overrides.mock_dependency_flag !== undefined ? { mock_dependency_flag: overrides.mock_dependency_flag } : {};
}

export function applyConfigToRule(rule: RuleMetadata, overrides?: ConfigRuleOverride): RuleMetadata {
  if (overrides === undefined) {
    return { ...rule, evaluation: { ...rule.evaluation } };
  }
  assertOptionalBooleanOverride(rule.id, 'enabled', overrides.enabled);
  assertOptionalSeverityOverride(rule.id, overrides.severity);
  assertOptionalBooleanOverride(rule.id, 'execution_proof', overrides.execution_proof);
  assertOptionalBooleanOverride(rule.id, 'mock_dependency_flag', overrides.mock_dependency_flag);
  const thresholds = overrides.thresholds ?? {};
  assertOverrideThresholdKeys(rule.id, thresholds);
  const pass = resolvePassAtLeastOverride(rule, thresholds);
  const fail = resolveFailAtMostOverride(rule, thresholds);
  assertPassAboveFail(rule.id, pass, fail);
  return {
    ...rule,
    evaluation: { ...rule.evaluation, pass_at_least: pass, fail_at_most: fail },
    severity: resolveSeverityOverride(rule, overrides),
    ...executionProofOverride(overrides),
    ...mockDependencyFlagOverride(overrides),
  };
}
