/**
 * Unit tests for the extracted CLI argument-parsing module (src/cli/arguments.ts).
 * These pin the parse/validate contract; end-to-end CLI behavior stays pinned by tests/cli.test.ts.
 */

import {
  parseArgs,
  handleValueLessFlag,
  parseDeclaredRevision,
  parsePositiveInt,
  finalizeOptions,
  isTestType,
} from '../../src/cli/arguments';
import type { Options } from '../../src/cli/arguments';
import { createBuiltInRuleRegistry } from '../../src/application/composition/create-built-in-rules';
import { TestType } from '../../src/core/analysis';
import { UsageError } from '../../src/core/config';

const rules = createBuiltInRuleRegistry();

function baseOptions(): Options {
  return { test: '', type: TestType.UNKNOWN, rules: [], format: 'json', coverageMap: [] };
}

describe('cli/arguments', () => {
  describe('isTestType', () => {
    it('accepts known test types and rejects unknown', () => {
      expect(isTestType('UNIT')).toBe(true);
      expect(isTestType('E2E')).toBe(true);
      expect(isTestType('SMOKE')).toBe(false);
      expect(isTestType('')).toBe(false);
    });
  });

  describe('parseArgs - valid parsing', () => {
    it('parses --test, --type, --rule, --format, --coverage-map', () => {
      const options = parseArgs(
        [
          '--test',
          'foo.test.ts',
          '--type',
          'UNIT',
          '--rule',
          'CT-INT-001',
          '--format',
          'json',
          '--coverage-map',
          'a=b',
        ],
        rules,
      );
      expect(options.test).toBe('foo.test.ts');
      expect(options.type).toBe(TestType.UNIT);
      expect(options.rules).toEqual(['CT-INT-001']);
      expect(options.format).toBe('json');
      expect(options.coverageMap).toEqual(['a=b']);
      expect(options.ruleExplicit).toBe(true);
    });

    it('parses --mutation-source-revision (valid git rev)', () => {
      const options = parseArgs(['--test', 't.test.ts', '--mutation-source-revision', 'abc1234'], rules);
      expect(options.mutationSourceRevision).toBe('abc1234');
    });

    it('parses --log-max (positive integer)', () => {
      const options = parseArgs(['--test', 't.test.ts', '--log-max', '1024'], rules);
      expect(options.logMax).toBe(1024);
    });
  });

  describe('parseArgs - errors', () => {
    it('unknown flag -> UsageError', () => {
      expect(() => parseArgs(['--bogus', 'x'], rules)).toThrow(UsageError);
      expect(() => parseArgs(['--bogus', 'x'], rules)).toThrow("unknown argument '--bogus'");
    });

    it('missing value -> UsageError', () => {
      expect(() => parseArgs(['--test'], rules)).toThrow(UsageError);
      expect(() => parseArgs(['--test'], rules)).toThrow("missing value for '--test'");
    });

    it('invalid --type -> UsageError', () => {
      expect(() => parseArgs(['--test', 't.test.ts', '--type', 'SMOKE'], rules)).toThrow(UsageError);
      expect(() => parseArgs(['--test', 't.test.ts', '--type', 'SMOKE'], rules)).toThrow("invalid --type 'SMOKE'");
    });

    it('--coverage-map without = -> UsageError', () => {
      expect(() => parseArgs(['--test', 't.test.ts', '--coverage-map', 'no-equals'], rules)).toThrow(UsageError);
      expect(() => parseArgs(['--test', 't.test.ts', '--coverage-map', 'no-equals'], rules)).toThrow(
        "invalid --coverage-map 'no-equals'; expected '<from>=<to>'",
      );
    });

    it('invalid --mutation-source-revision -> UsageError', () => {
      expect(() => parseArgs(['--test', 't.test.ts', '--mutation-source-revision', 'bad rev'], rules)).toThrow(
        UsageError,
      );
      expect(() => parseArgs(['--test', 't.test.ts', '--mutation-source-revision', 'bad rev'], rules)).toThrow(
        "invalid --mutation-source-revision 'bad rev'",
      );
    });

    it('invalid --log-max -> UsageError', () => {
      expect(() => parseArgs(['--test', 't.test.ts', '--log-max', '0'], rules)).toThrow(UsageError);
      expect(() => parseArgs(['--test', 't.test.ts', '--log-max', '0'], rules)).toThrow("invalid --log-max '0'");
      expect(() => parseArgs(['--test', 't.test.ts', '--log-max', 'abc'], rules)).toThrow(UsageError);
    });
  });

  describe('handleValueLessFlag', () => {
    it('handles supported flags and returns false for unknown', () => {
      const options = baseOptions();
      expect(handleValueLessFlag('--per-test-run', options, rules)).toBe(true);
      expect(options.perTestRun).toBe(true);
      expect(handleValueLessFlag('--per-declaration-coverage', options, rules)).toBe(true);
      expect(options.perDeclarationCoverage).toBe(true);
      expect(handleValueLessFlag('--no-log', options, rules)).toBe(true);
      expect(options.noLog).toBe(true);
      expect(handleValueLessFlag('--all-rules', options, rules)).toBe(true);
      expect(options.ruleExplicit).toBe(true);
      expect(options.rules.length).toBeGreaterThan(0);
      expect(handleValueLessFlag('--test', options, rules)).toBe(false);
    });
  });

  describe('parseDeclaredRevision / parsePositiveInt', () => {
    it('accepts valid revisions and rejects invalid ones', () => {
      expect(parseDeclaredRevision('--mutation-source-revision', 'abc1234')).toBe('abc1234');
      expect(parseDeclaredRevision('--mutation-source-revision', 'unknown')).toBe('unknown');
      expect(parseDeclaredRevision('--mutation-source-revision', 'v1.2.3')).toBe('v1.2.3');
      expect(() => parseDeclaredRevision('--mutation-source-revision', 'bad rev')).toThrow(UsageError);
    });

    it('accepts positive integers and rejects invalid ones', () => {
      expect(parsePositiveInt('--log-max', '1')).toBe(1);
      expect(parsePositiveInt('--log-max', '42')).toBe(42);
      expect(() => parsePositiveInt('--log-max', '0')).toThrow(UsageError);
      expect(() => parsePositiveInt('--log-max', '-1')).toThrow(UsageError);
      expect(() => parsePositiveInt('--log-max', '1.5')).toThrow(UsageError);
    });
  });

  describe('finalizeOptions', () => {
    it('requires --test', () => {
      const options = baseOptions();
      expect(() => finalizeOptions(options, rules)).toThrow(UsageError);
      expect(() => finalizeOptions(options, rules)).toThrow('--test <path> is required');
    });

    it('defaults the rule when omitted', () => {
      const options = baseOptions();
      options.test = 'foo.test.ts';
      finalizeOptions(options, rules);
      expect(options.rules).toEqual(['CT-INT-001']);
      expect(options.ruleExplicit).toBe(false);
    });

    it('preserves an explicit rule', () => {
      const options = baseOptions();
      options.test = 'foo.test.ts';
      options.rules = ['CT-INT-001'];
      options.ruleExplicit = true;
      finalizeOptions(options, rules);
      expect(options.rules).toEqual(['CT-INT-001']);
      expect(options.ruleExplicit).toBe(true);
    });
  });
});
