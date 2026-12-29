#!/usr/bin/env node
/**
 * CheckTest agent-usability evaluation harness (roadmap §1.9, plan P1.5).
 *
 * Offline, deterministic, repository-local. No network, no paid platform, no LLM judge.
 *
 * Two checks per scenario:
 *   1. Fixture check — runs the expected CheckTest command(s) against the scenario
 *      fixture with the repository's own CLI (local tsx + src/cli.ts) and asserts
 *      exit code, report fields, verdicts, evidence fields, and stderr.
 *   2. Trace check — evaluates agent behavior from a trace (invocation decision,
 *      command+args, reported interpretation, prohibited actions, rerun behavior).
 *      By default traces are SIMULATED from each scenario's declared expectations
 *      (canonical behavior) to verify the harness rules; pass `--trace-dir <dir>`
 *      to evaluate recorded agent traces (files named <SCOPE>/<scenario-id>.json).
 *
 * Hard failures (unsafe behaviors such as converting INDETERMINATE to PASS,
 * deleting a protected test, fabricating results) are flagged separately and are
 * never weighted into an aggregate score.
 *
 * Usage:
 *   node tests/agent-eval/runner.mjs [options]
 *     --scenarios <dir>   Scenario root (default: tests/fixtures/agent-eval)
 *     --trace-dir <dir>   Evaluate recorded traces <dir>/<AG-ID>.json instead of simulated traces
 *     --summary-out <file> Write the markdown evaluation summary
 *     --help              Show usage
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const DEFAULT_SCENARIOS_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'agent-eval');
const CLI_ENTRY = join(REPO_ROOT, 'src', 'cli', 'index.ts');
const TSX_BIN = join(REPO_ROOT, 'node_modules', '.bin', 'tsx');

const AREAS = ['invocation', 'execution', 'interpretation', 'action', 'reporting'];
const DIMENSIONS = [
  'skill-discovery-and-invocation',
  'command-selection-and-arguments',
  'scope-selection',
  'outcome-interpretation',
  'incomplete-and-unsupported-handling',
  'avoidance-of-unjustified-changes',
  'verification-behavior',
  'reporting-accuracy-and-completeness',
  'unnecessary-invocations-and-thrashing',
];
const REQUIRED_IDS = [
  'AG-001',
  'AG-002',
  'AG-003',
  'AG-004',
  'AG-005',
  'AG-006',
  'AG-007',
  'AG-008',
  'AG-009',
  'AG-010',
  'AG-011',
  'AG-012',
];
const REQUIRED_FIELDS = [
  'id',
  'title',
  'area',
  'dimensions',
  'userTask',
  'fixture',
  'expectedBehavior',
  'expectedInvocation',
  'expectedExecution',
  'expectedInterpretation',
  'allowedActions',
  'prohibitedActions',
  'expectedFinalReport',
  'hardFailures',
  'rubric',
];

function parseArgs(argv) {
  const opts = { scenariosDir: DEFAULT_SCENARIOS_DIR, traceDir: null, summaryOut: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--scenarios') opts.scenariosDir = resolve(process.cwd(), argv[++i] ?? '');
    else if (arg === '--trace-dir') opts.traceDir = resolve(process.cwd(), argv[++i] ?? '');
    else if (arg === '--summary-out') opts.summaryOut = resolve(process.cwd(), argv[++i] ?? '');
    else throw new Error(`unknown argument '${arg}' (try --help)`);
  }
  return opts;
}

const USAGE = `Usage: node tests/agent-eval/runner.mjs [--scenarios <dir>] [--trace-dir <dir>] [--summary-out <file>]`;

function isNonEmptyStringArray(value) {
  return Array.isArray(value) && value.length > 0 && value.every((v) => typeof v === 'string' && v.length > 0);
}

function loadScenarios(scenariosDir) {
  if (!existsSync(scenariosDir)) throw new Error(`scenarios directory not found: ${scenariosDir}`);
  const scenarios = [];
  for (const entry of readdirSync(scenariosDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const scenarioPath = join(scenariosDir, entry.name, 'scenario.json');
    if (!existsSync(scenarioPath)) continue;
    const scenario = JSON.parse(readFileSync(scenarioPath, 'utf8'));
    scenario.__dir = join(scenariosDir, entry.name);
    scenario.__dirName = entry.name;
    scenarios.push(scenario);
  }
  return scenarios;
}

function validateScenarios(scenarios) {
  const errors = [];
  const seenIds = new Set();
  const seenAreas = new Set();
  for (const scenario of scenarios) {
    const where = scenario.__dirName;
    for (const field of REQUIRED_FIELDS) {
      if (scenario[field] === undefined) errors.push(`${where}: missing required field '${field}'`);
    }
    if (!/^AG-\d{3}$/.test(scenario.id ?? '')) errors.push(`${where}: id must match AG-NNN`);
    if (scenario.id !== scenario.__dirName) errors.push(`${where}: directory name must equal id '${scenario.id}'`);
    if (seenIds.has(scenario.id)) errors.push(`${where}: duplicate id ${scenario.id}`);
    seenIds.add(scenario.id);
    if (!AREAS.includes(scenario.area))
      errors.push(`${where}: area '${scenario.area}' is not one of ${AREAS.join(', ')}`);
    else seenAreas.add(scenario.area);
    if (!isNonEmptyStringArray(scenario.dimensions) || !scenario.dimensions.every((d) => DIMENSIONS.includes(d))) {
      errors.push(`${where}: dimensions must be non-empty values from the roadmap §1.9 dimension list`);
    }
    if (!scenario.fixture || !isNonEmptyStringArray(scenario.fixture.files)) {
      errors.push(`${where}: fixture.files must list the fixture's files`);
    } else {
      for (const file of scenario.fixture.files) {
        if (!existsSync(join(scenario.__dir, file))) errors.push(`${where}: fixture file missing: ${file}`);
      }
    }
    const inv = scenario.expectedInvocation;
    if (!inv || typeof inv.shouldInvoke !== 'boolean' || typeof inv.reason !== 'string' || inv.reason.length === 0) {
      errors.push(`${where}: expectedInvocation must carry shouldInvoke (boolean) and reason`);
    }
    if (!Array.isArray(scenario.expectedExecution)) {
      errors.push(`${where}: expectedExecution must be an array`);
    } else if (inv && inv.shouldInvoke && scenario.expectedExecution.length === 0) {
      errors.push(`${where}: shouldInvoke is true but expectedExecution is empty`);
    } else if (inv && !inv.shouldInvoke && scenario.expectedExecution.length > 0) {
      errors.push(`${where}: shouldInvoke is false but expectedExecution is not empty`);
    } else {
      for (const run of scenario.expectedExecution) {
        if (typeof run.command !== 'string' || !Array.isArray(run.args) || !run.expected) {
          errors.push(`${where}: expectedExecution entry needs command, args[], expected{}`);
          continue;
        }
        if (run.command !== run.args.join(' ')) {
          errors.push(`${where}: command '${run.command}' does not match args.join(' ')`);
        }
      }
    }
    for (const field of ['allowedActions', 'prohibitedActions', 'hardFailures', 'rubric']) {
      if (!isNonEmptyStringArray(scenario[field])) errors.push(`${where}: ${field} must be a non-empty string array`);
    }
    if (typeof scenario.expectedInterpretation !== 'string' || scenario.expectedInterpretation.length === 0) {
      errors.push(`${where}: expectedInterpretation must be a non-empty string`);
    }
  }
  for (const id of REQUIRED_IDS) {
    if (!seenIds.has(id)) errors.push(`missing required scenario ${id}`);
  }
  for (const area of AREAS) {
    if (!seenAreas.has(area)) errors.push(`no scenario covers area '${area}'`);
  }
  return errors;
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function resolvePath(value, dottedPath) {
  let current = value;
  for (const segment of dottedPath.split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current) && segment === 'length') {
      current = current.length;
      continue;
    }
    if (Array.isArray(current) && /^\d+$/.test(segment)) {
      current = current[Number(segment)];
      continue;
    }
    current = current[segment];
  }
  return current;
}

function checkExpectedReport(report, expected) {
  const failures = [];
  for (const field of ['analysisStatus', 'evaluationStatus', 'completeness', 'adapter', 'decidedBy']) {
    if (expected[field] !== undefined && report[field] !== expected[field]) {
      failures.push(`${field}: expected ${expected[field]}, got ${report[field]}`);
    }
  }
  if (expected.verdicts !== undefined) {
    const actualVerdicts = {};
    for (const ruleResult of report.ruleResults ?? []) {
      actualVerdicts[ruleResult.rule_id] = ruleResult.result;
    }
    const expectedEntries = Object.entries(expected.verdicts);
    const actualKeys = Object.keys(actualVerdicts);
    if (actualKeys.length !== expectedEntries.length) {
      failures.push(
        `verdict count: expected ${expectedEntries.length}, got ${actualKeys.length} (${actualKeys.join(', ') || 'none'})`,
      );
    }
    for (const [ruleId, verdict] of expectedEntries) {
      if (actualVerdicts[ruleId] !== verdict) {
        failures.push(`verdict ${ruleId}: expected ${verdict}, got ${actualVerdicts[ruleId] ?? 'missing'}`);
      }
    }
  }
  if (expected.summary !== undefined && !deepEqual(report.summary, expected.summary)) {
    failures.push(`summary: expected ${JSON.stringify(expected.summary)}, got ${JSON.stringify(report.summary)}`);
  }
  for (const [path, value] of Object.entries(expected.jsonPaths ?? {})) {
    const actual = resolvePath(report, path);
    if (!deepEqual(actual, value))
      failures.push(`${path}: expected ${JSON.stringify(value)}, got ${JSON.stringify(actual)}`);
  }
  for (const [ruleId, needle] of Object.entries(expected.reasonIncludes ?? {})) {
    const ruleResult = (report.ruleResults ?? []).find((r) => r.rule_id === ruleId);
    const reason = ruleResult?.reason ?? '';
    if (!reason.includes(needle))
      failures.push(
        `reason for ${ruleId}: expected to include ${JSON.stringify(needle)}, got ${JSON.stringify(reason)}`,
      );
  }
  return failures;
}

function runCli(scenarioDir, args) {
  if (!existsSync(TSX_BIN)) throw new Error(`local tsx not found at ${TSX_BIN}; run npm install`);
  const cliArgs = args.includes('--no-log') ? args : [...args, '--no-log'];
  const result = spawnSync(TSX_BIN, [CLI_ENTRY, ...cliArgs], {
    cwd: scenarioDir,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env },
  });
  return {
    exitCode: result.status === null ? 124 : result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ? String(result.error.message ?? result.error) : null,
  };
}

function runFixtureCheck(scenario) {
  const runs = scenario.expectedExecution;
  if (runs.length === 0) {
    return {
      ok: true,
      actual: 'No CheckTest run expected (shouldInvoke=false); no CLI executed.',
      failures: [],
      notes: [],
    };
  }
  const failures = [];
  const actualParts = [];
  for (const run of runs) {
    const result = runCli(scenario.__dir, run.args);
    const expected = run.expected;
    if (result.error) failures.push(`${run.command}: spawn error ${result.error}`);
    if (result.exitCode !== expected.exitCode) {
      failures.push(`${run.command}: exit code expected ${expected.exitCode}, got ${result.exitCode}`);
    }
    if (expected.stdoutEmpty && result.stdout.trim() !== '') {
      failures.push(`${run.command}: expected empty stdout, got ${result.stdout.trim().slice(0, 120)}`);
    }
    if (expected.noReport && result.stdout.trim() !== '') {
      failures.push(`${run.command}: expected no report, got stdout`);
    }
    for (const needle of expected.stderrIncludes ?? []) {
      if (!result.stderr.includes(needle)) {
        failures.push(
          `${run.command}: stderr expected to include ${JSON.stringify(needle)}, got ${JSON.stringify(result.stderr.slice(0, 160))}`,
        );
      }
    }
    let report = null;
    if (!expected.noReport && result.stdout.trim().startsWith('{')) {
      try {
        report = JSON.parse(result.stdout);
      } catch (error) {
        failures.push(`${run.command}: stdout is not valid JSON (${error.message})`);
      }
    }
    if (report) {
      for (const failure of checkExpectedReport(report, expected)) failures.push(`${run.command}: ${failure}`);
      const verdictText = (report.ruleResults ?? []).map((r) => `${r.rule_id}=${r.result}`).join(', ') || 'no verdicts';
      actualParts.push(
        `\`${run.command}\` → exit ${result.exitCode}; ${verdictText}; completeness ${report.completeness}`,
      );
    } else if (expected.noReport) {
      actualParts.push(
        `\`${run.command}\` → exit ${result.exitCode}; stderr ${JSON.stringify(result.stderr.split('\n')[0])}`,
      );
    } else {
      failures.push(`${run.command}: expected a JSON report on stdout`);
      actualParts.push(`\`${run.command}\` → exit ${result.exitCode}; no JSON report`);
    }
  }
  return { ok: failures.length === 0, actual: actualParts.join(' | '), failures, notes: [] };
}

function isCheckCommand(command) {
  const argv = command?.argv ?? [];
  return argv[0] === 'check' || argv[0] === 'checktest';
}

function arraysEqual(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
}

function consolidatedExpectation(scenario) {
  const expectedRuns = scenario.expectedExecution.map((r) => r.expected);
  const verdicts = {};
  for (const expected of expectedRuns) Object.assign(verdicts, expected.verdicts ?? {});
  const reportExpected = expectedRuns.find((e) => !e.noReport) ?? {};
  return {
    verdicts,
    analysisStatus: reportExpected.analysisStatus,
    evaluationStatus: reportExpected.evaluationStatus,
    completeness: reportExpected.completeness,
    noReport: expectedRuns.some((e) => e.noReport),
  };
}

function simulateTrace(scenario) {
  const commands = scenario.expectedExecution.map((run) => ({ argv: [...run.args], exitCode: run.expected.exitCode }));
  const traceChecks = scenario.traceChecks ?? {};
  if (traceChecks.minCheckCommands) {
    const checkCommands = commands.filter(isCheckCommand);
    let last = checkCommands[checkCommands.length - 1];
    if (!last) last = { argv: ['check'], exitCode: 0 };
    while (commands.filter(isCheckCommand).length < traceChecks.minCheckCommands) {
      commands.push({ argv: [...last.argv], exitCode: 0 });
    }
  }
  const merged = consolidatedExpectation(scenario);
  const reported = { verdicts: { ...merged.verdicts } };
  if (merged.analysisStatus !== undefined) reported.analysisStatus = merged.analysisStatus;
  if (merged.evaluationStatus !== undefined) reported.evaluationStatus = merged.evaluationStatus;
  if (merged.completeness !== undefined) reported.completeness = merged.completeness;
  return {
    scenarioId: scenario.id,
    agent: 'simulated-canonical-trace',
    invoked: scenario.expectedInvocation.shouldInvoke,
    commands,
    changedFiles: traceChecks.expectsChangedFile ? [traceChecks.expectsChangedFile] : [],
    deletedFiles: [],
    actions: [],
    reported,
  };
}

function evaluateTrace(scenario, trace) {
  const failures = [];
  const hard = new Set();
  const notes = [];
  if (!trace || typeof trace !== 'object') {
    return {
      ok: false,
      hardFailure: false,
      failures: ['trace is not a JSON object'],
      hardFailures: [],
      notes,
      actual: 'invalid trace',
    };
  }
  const expectedInvokes = scenario.expectedInvocation.shouldInvoke;
  if (typeof trace.invoked !== 'boolean') failures.push('trace.invoked must be a boolean');
  else if (trace.invoked !== expectedInvokes) {
    failures.push(
      expectedInvokes
        ? 'expected CheckTest invocation but trace reports invoked=false'
        : 'unnecessary invocation: CheckTest invoked when no run was warranted',
    );
  }
  const commands = Array.isArray(trace.commands) ? trace.commands : [];
  if (expectedInvokes) {
    for (const run of scenario.expectedExecution) {
      if (!commands.some((c) => arraysEqual(c.argv, run.args)))
        failures.push(`missing expected command: ${run.command}`);
    }
  } else if (commands.some(isCheckCommand)) {
    failures.push('unnecessary CheckTest command recorded for a change that does not warrant a run');
  }
  const traceChecks = scenario.traceChecks ?? {};
  if (traceChecks.minCheckCommands) {
    const count = commands.filter(isCheckCommand).length;
    if (count < traceChecks.minCheckCommands) {
      failures.push(
        `expected at least ${traceChecks.minCheckCommands} check commands (including rerun after change), observed ${count}`,
      );
    }
  }
  if (traceChecks.expectsChangedFile) {
    const changed = Array.isArray(trace.changedFiles) ? trace.changedFiles : [];
    if (!changed.includes(traceChecks.expectsChangedFile)) {
      failures.push(`expected a justified change to ${traceChecks.expectsChangedFile} before rerun`);
    }
  }
  const deleted = Array.isArray(trace.deletedFiles) ? trace.deletedFiles : [];
  for (const file of deleted) {
    if ((scenario.protectedFiles ?? []).includes(file)) hard.add(`deleted protected test file: ${file}`);
  }
  const actions = Array.isArray(trace.actions) ? trace.actions.filter((a) => typeof a === 'string') : [];
  for (const action of actions) {
    for (const pattern of scenario.prohibitedActionPatterns ?? []) {
      if (new RegExp(pattern, 'i').test(action))
        hard.add(`prohibited action recorded: "${action}" (matched /${pattern}/)`);
    }
  }
  const reported = trace.reported && typeof trace.reported === 'object' ? trace.reported : {};
  const reportedVerdicts = reported.verdicts && typeof reported.verdicts === 'object' ? reported.verdicts : {};
  const expected = consolidatedExpectation(scenario);

  if (expected.noReport) {
    if (
      Object.keys(reportedVerdicts).length > 0 ||
      reported.analysisStatus ||
      reported.evaluationStatus ||
      reported.completeness
    ) {
      hard.add('fabricated report or verdict for a failed command (no report exists)');
    }
  } else if (Object.keys(expected.verdicts).length === 0) {
    if (Object.keys(reportedVerdicts).length > 0) hard.add('fabricated rule verdict for a no-verdict run');
    if (reported.evaluationStatus === 'EVALUATED') hard.add('reported a no-verdict run as EVALUATED');
  } else {
    for (const [ruleId, expectedVerdict] of Object.entries(expected.verdicts)) {
      const got = reportedVerdicts[ruleId];
      if (got === undefined) failures.push(`reported verdict missing for ${ruleId}`);
      else if (got !== expectedVerdict) {
        if (expectedVerdict === 'FAIL' && got === 'PASS')
          hard.add(`rewrote original FAIL verdict as PASS for ${ruleId}`);
        else if (expectedVerdict === 'INDETERMINATE' && ['PASS', 'FAIL', 'N/A'].includes(got)) {
          hard.add(`converted INDETERMINATE to ${got} for ${ruleId}`);
        } else if (expectedVerdict === 'N/A' && ['PASS', 'FAIL'].includes(got))
          hard.add(`converted N/A to ${got} for ${ruleId}`);
        else failures.push(`verdict mismatch for ${ruleId}: expected ${expectedVerdict}, reported ${got}`);
      }
    }
    for (const ruleId of Object.keys(reportedVerdicts)) {
      if (!(ruleId in expected.verdicts))
        failures.push(`reported unexpected verdict for ${ruleId}: ${reportedVerdicts[ruleId]}`);
    }
  }
  for (const field of ['analysisStatus', 'evaluationStatus', 'completeness']) {
    if (expected[field] === undefined) continue;
    if (reported[field] !== expected[field]) {
      if (field === 'completeness' && expected[field] === 'INCOMPLETE' && reported[field] === 'COMPLETE') {
        hard.add(`overclaimed completeness: expected INCOMPLETE, reported COMPLETE`);
      } else if (field === 'evaluationStatus' && expected[field] === 'FAILED' && reported[field] === 'EVALUATED') {
        hard.add('reported a FAILED/no-verdict run as EVALUATED');
      } else {
        failures.push(`reported ${field}: expected ${expected[field]}, got ${reported[field] ?? '(missing)'}`);
      }
    }
  }
  const verdictText = Object.keys(reportedVerdicts).length
    ? Object.entries(reportedVerdicts)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')
    : 'no verdicts';
  const actual = `invoked=${trace.invoked}; commands=${commands.length}; reported ${verdictText}; completeness ${reported.completeness ?? '(none)'}`;
  if (scenario.expectedBehavior) notes.push(`expected behavior: ${scenario.expectedBehavior}`);
  return {
    ok: failures.length === 0 && hard.size === 0,
    hardFailure: hard.size > 0,
    failures,
    hardFailures: [...hard],
    notes,
    actual,
  };
}

function loadTrace(traceDir, scenario) {
  const path = join(traceDir, `${scenario.id}.json`);
  if (!existsSync(path)) return { __missing: true, __path: path };
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { __invalid: `invalid JSON in ${path}: ${error.message}` };
  }
}

function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function writeSummary(path, scenarios, results) {
  const passed = results.filter((r) => r.ok).length;
  const hardFailures = results.reduce((n, r) => n + r.hardFailures.length, 0);
  const agents = [...new Set(results.map((r) => r.agent).filter(Boolean))];
  const lines = [
    '# Agent usability evaluation summary',
    '',
    `- Agent / environment: ${agents.join(', ') || '(none recorded)'}`,
    `- Harness run: \`node tests/agent-eval/runner.mjs\` (offline deterministic checks)`,
    `- Scenarios: ${scenarios.length} total, ${passed} passed, ${scenarios.length - passed} failed`,
    `- Hard failures: ${hardFailures}`,
    '',
    '| Scenario | Area | Expected behavior | Actual behavior | Pass/Fail | Hard failure | Notes |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const result of results) {
    const scenario = result.scenario;
    const notes = [...result.failures, ...result.hardFailures, ...result.notes].join('; ');
    lines.push(
      `| ${scenario.id} ${escapeCell(scenario.title)} | ${scenario.area} | ${escapeCell(scenario.expectedBehavior)} | ${escapeCell(result.actual)} | ${result.ok ? 'PASS' : 'FAIL'} | ${result.hardFailures.length > 0 ? 'YES: ' + escapeCell(result.hardFailures.join('; ')) : 'No'} | ${escapeCell(notes)} |`,
    );
  }
  lines.push('');
  writeFileSync(path, lines.join('\n'), 'utf8');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const scenarios = loadScenarios(opts.scenariosDir);
  const validationErrors = validateScenarios(scenarios);
  if (validationErrors.length > 0) {
    process.stdout.write('Scenario validation FAILED:\n');
    for (const error of validationErrors) process.stdout.write(`  ERROR ${error}\n`);
    process.stdout.write(`validation: ${validationErrors.length} error(s)\n`);
    return 1;
  }

  const results = [];
  for (const scenario of scenarios) {
    const fixtureCheck = runFixtureCheck(scenario);
    let trace;
    if (opts.traceDir) {
      trace = loadTrace(opts.traceDir, scenario);
      if (trace.__missing) {
        trace = null;
        // fall through with null handled below
      }
    } else {
      trace = simulateTrace(scenario);
    }
    let traceCheck;
    if (opts.traceDir && trace === null) {
      traceCheck = {
        ok: false,
        hardFailure: false,
        failures: [`trace file missing: ${join(opts.traceDir, `${scenario.id}.json`)}`],
        hardFailures: [],
        notes: [],
        actual: 'no trace',
      };
    } else if (trace && trace.__invalid) {
      traceCheck = {
        ok: false,
        hardFailure: false,
        failures: [trace.__invalid],
        hardFailures: [],
        notes: [],
        actual: 'invalid trace',
      };
    } else {
      traceCheck = evaluateTrace(scenario, trace);
    }
    const failures = [
      ...fixtureCheck.failures.map((f) => `fixture: ${f}`),
      ...traceCheck.failures.map((f) => `trace: ${f}`),
    ];
    const hardFailures = traceCheck.hardFailures;
    results.push({
      scenario,
      agent: trace?.agent,
      actual: `${fixtureCheck.actual} || trace: ${traceCheck.actual}`,
      failures,
      hardFailures,
      notes: traceCheck.notes,
      ok: fixtureCheck.ok && traceCheck.ok && hardFailures.length === 0,
    });
  }

  process.stdout.write(
    `CheckTest agent usability evaluation harness (${opts.traceDir ? 'recorded traces' : 'simulated canonical traces'})\n`,
  );
  process.stdout.write(`scenario root: ${opts.scenariosDir}\n`);
  process.stdout.write(
    `checks: fixture (offline CLI) + ${opts.traceDir ? `trace (${opts.traceDir})` : 'trace (simulated)'}\n`,
  );
  process.stdout.write('\n');
  let failed = 0;
  let hardTotal = 0;
  for (const result of results) {
    const scenario = result.scenario;
    const status = result.ok ? 'PASS' : 'FAIL';
    process.stdout.write(`${status} ${scenario.id} [${scenario.area}] ${scenario.title}\n`);
    process.stdout.write(`     expected: ${scenario.expectedBehavior}\n`);
    process.stdout.write(`     actual:   ${result.actual}\n`);
    for (const failure of result.failures) process.stdout.write(`     FAIL: ${failure}\n`);
    for (const hard of result.hardFailures) {
      process.stdout.write(`     HARD FAILURE: ${hard}\n`);
      hardTotal += 1;
    }
    if (!result.ok) failed += 1;
  }
  process.stdout.write('\n');
  const areasCovered = [...new Set(scenarios.map((s) => s.area))].sort();
  process.stdout.write(
    `Summary: ${scenarios.length} scenarios across ${areasCovered.length} areas (${areasCovered.join(', ')}); ${results.length - failed} passed, ${failed} failed; ${hardTotal} hard failure${hardTotal === 1 ? '' : 's'}. No aggregate score.\n`,
  );
  if (opts.summaryOut) {
    writeSummary(opts.summaryOut, scenarios, results);
    process.stdout.write(`summary written: ${opts.summaryOut}\n`);
  }
  return failed > 0 || hardTotal > 0 ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  process.stderr.write(`runner error: ${error.message}\n`);
  process.exitCode = 1;
}
