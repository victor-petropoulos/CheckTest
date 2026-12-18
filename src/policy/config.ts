/**
 * Policy config section parser (docs/policy-contract.md §5, §7; ADR-054).
 *
 * Parses the optional top-level `policy` key of checktest.config.json. The
 * caller (src/core/config.ts) converts PolicyConfigError into UsageError so the
 * fail-closed config shape is identical to the rest of the parser. No imports
 * from core or adapters — the policy layer stays provider-neutral.
 */

import {
  DEFAULT_POLICY_CONDITIONS,
  POLICY_ACTIONS,
  POLICY_CONDITIONS,
  type PolicyAction,
  type PolicyCondition,
  type PolicyConfig,
  type PolicyException,
} from './types';

/** A policy config parse failure; message already carries the `invalid --config:` prefix. */
export class PolicyConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyConfigError';
  }
}

const ALLOWED_POLICY_KEYS = [...POLICY_CONDITIONS, 'exceptions'] as const;
const ALLOWED_EXCEPTION_KEYS = ['rule', 'condition', 'action', 'reason'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPolicyCondition(value: unknown): value is PolicyCondition {
  return typeof value === 'string' && (POLICY_CONDITIONS as readonly string[]).includes(value);
}

function isPolicyAction(value: unknown): value is PolicyAction {
  return typeof value === 'string' && (POLICY_ACTIONS as readonly string[]).includes(value);
}

function fail(message: string): never {
  throw new PolicyConfigError(`invalid --config: ${message}`);
}

/**
 * Parse the `policy` key value into a resolved PolicyConfig.
 * Omitted conditions take DEFAULT_POLICY_CONDITIONS; unknown keys/actions or
 * malformed exceptions fail closed.
 */
export function parsePolicySection(raw: unknown, knownRuleIds: readonly string[]): PolicyConfig {
  if (!isRecord(raw)) fail('"policy" must be an object');
  for (const key of Object.keys(raw)) {
    if (!(ALLOWED_POLICY_KEYS as readonly string[]).includes(key)) {
      fail(`unknown policy key '${key}'`);
    }
  }
  const conditions = { ...DEFAULT_POLICY_CONDITIONS } as Record<PolicyCondition, PolicyAction>;
  for (const condition of POLICY_CONDITIONS) {
    const value = raw[condition];
    if (value === undefined) continue;
    if (!isPolicyAction(value)) {
      fail(`policy '${condition}' must be block|warn|ignore`);
    }
    conditions[condition] = value;
  }
  const exceptions = raw.exceptions === undefined ? [] : parseExceptions(raw.exceptions, knownRuleIds);
  return { conditions, exceptions };
}

function parseExceptions(raw: unknown, knownRuleIds: readonly string[]): PolicyException[] {
  if (!Array.isArray(raw)) fail('"policy.exceptions" must be an array');
  const known = new Set(knownRuleIds);
  const seen = new Set<string>();
  const exceptions: PolicyException[] = [];
  for (const entry of raw) {
    const parsed = parseException(entry, known);
    const key = `${parsed.rule}|${parsed.condition ?? ''}`;
    if (seen.has(key)) {
      const suffix = parsed.condition === undefined ? '' : ` condition '${parsed.condition}'`;
      fail(`duplicate policy exception for rule '${parsed.rule}'${suffix}`);
    }
    seen.add(key);
    exceptions.push(parsed);
  }
  return exceptions;
}

function parseException(raw: unknown, known: Set<string>): PolicyException {
  if (!isRecord(raw)) fail('policy exception must be an object');
  for (const key of Object.keys(raw)) {
    if (!(ALLOWED_EXCEPTION_KEYS as readonly string[]).includes(key)) {
      fail(`unknown policy exception key '${key}'`);
    }
  }
  const rule = parseExceptionRule(raw.rule, known);
  const condition = parseExceptionCondition(raw.condition);
  const action = raw.action;
  if (!isPolicyAction(action)) {
    fail("policy exception 'action' must be block|warn|ignore");
  }
  const reason = raw.reason;
  if (typeof reason !== 'string' || reason.trim() === '') {
    fail("policy exception 'reason' must be a non-empty string");
  }
  return {
    rule,
    ...(condition !== undefined ? { condition } : {}),
    action,
    reason,
  };
}

function parseExceptionRule(value: unknown, known: Set<string>): string {
  if (typeof value !== 'string' || value === '' || !known.has(value)) {
    fail(`policy exception rule '${String(value)}' is not a registered rule id`);
  }
  return value;
}

function parseExceptionCondition(value: unknown): PolicyCondition | undefined {
  if (value === undefined) return undefined;
  if (!isPolicyCondition(value)) {
    fail(`policy exception condition '${String(value)}' is not a policy condition`);
  }
  return value;
}
