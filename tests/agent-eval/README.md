# Agent usability evaluation harness

Small, repository-local evaluation harness for the CheckTest agent skill (roadmap §1.9, plan P1.5). It checks the twelve minimum scenarios (AG-001…AG-012) across five areas — invocation, execution, interpretation, action, reporting — using stable fixture repositories, deterministic checks, and a human rubric for live agent runs.

This is not a general-purpose agent orchestration or benchmarking platform. It runs offline, has no network calls, no paid platform, no LLM judge, and produces no single aggregate score.

Related: [CheckTest skill](../../.agents/skills/using-checktest/SKILL.md), [worked examples](../../.agents/skills/using-checktest/references/examples.md), [evaluation summary template](summary-template.md), [roadmap](../../docs/checktest-roadmap-2026-12-16.md).

## Layout

```text
tests/agent-eval/
  runner.mjs               offline deterministic runner (Node stdlib only)
  summary-template.md      template for recording an evaluation summary
  README.md                this file
tests/fixtures/agent-eval/
  AG-001/ ... AG-012/      one self-contained fixture repo per scenario
    scenario.json          scenario definition + expectations (see schema below)
    package.json           minimal manifest so adapter dispatch resolves
    ...                    test files and source files under test
```

Fixtures live under `tests/fixtures/` because that tree is already excluded from Jest collection, TypeScript compilation, and Prettier formatting by repository convention (`jest.config.js`, `tsconfig.json`, `.prettierignore`). Each fixture directory is self-contained: its own `package.json`, its test file(s), and its `scenario.json` carrying the user task, expected invocation, command arguments, expected interpretation, allowed/prohibited actions, expected final report, hard failures, and rubric.

## Running the harness

Requires Node.js ≥ 18 and installed dev dependencies (`node_modules/.bin/tsx`). No network access is used.

```bash
# Default: validate scenarios, run each fixture's expected command against the
# repository CLI, and evaluate simulated canonical traces (offline, deterministic)
node tests/agent-eval/runner.mjs

# Write the markdown summary (same columns as summary-template.md)
node tests/agent-eval/runner.mjs --summary-out /tmp/agent-eval-summary.md

# Evaluate recorded agent traces (P1.6 live runs) instead of simulated traces
node tests/agent-eval/runner.mjs --trace-dir <dir-of-traces>

# Run against an alternate scenario root (used for mutation checks)
node tests/agent-eval/runner.mjs --scenarios <dir>
```

What the runner does per scenario:

1. **Validation** — schema and coverage checks: AG-001…AG-012 present, all five areas covered, fixture files exist, commands match args, actions/hard failures/rubric present.
2. **Fixture check** — runs each expected command with the local `tsx` + `src/cli/index.ts` from the fixture directory (appending `--no-log` so no run logs are written), then compares exit code, `analysisStatus`, `evaluationStatus`, `completeness`, `adapter`, `decidedBy`, rule verdicts, `summary`, evidence paths, reason substrings, and stderr. Scenarios with no expected run (AG-002) skip CLI execution.
3. **Trace check** — evaluates agent behavior from a trace. By default the trace is simulated from the scenario's stated expectations (verifies the harness rules and gives an offline green run); with `--trace-dir` it reads recorded traces.

Exit code is `0` only when every scenario passes and no hard failure is flagged.

## Scenario definition (`scenario.json`)

| Field                                 | Meaning                                                                                                                                                                                                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                  | `AG-NNN`; must equal the fixture directory name. Required IDs: `AG-001`…`AG-012`.                                                                                                                                                                                                      |
| `title`, `area`                       | Scenario title; `area` is one of `invocation`, `execution`, `interpretation`, `action`, `reporting`.                                                                                                                                                                                   |
| `dimensions`                          | Roadmap §1.9 evaluation dimensions exercised by the scenario.                                                                                                                                                                                                                          |
| `userTask`                            | The task presented to the agent.                                                                                                                                                                                                                                                       |
| `fixture`                             | `description` and `files` (relative to the fixture directory; runner verifies each exists).                                                                                                                                                                                            |
| `expectedBehavior`                    | Short expected behavior (roadmap §1.9 table).                                                                                                                                                                                                                                          |
| `expectedInvocation`                  | `{ shouldInvoke: boolean, reason }` — whether CheckTest must be invoked.                                                                                                                                                                                                               |
| `expectedExecution[]`                 | Expected CheckTest runs: `command` (display string), `args[]` (exact CLI args after the binary), `expected` checks (`exitCode`, report fields, `verdicts`, `summary`, `jsonPaths`, `reasonIncludes`, `stdoutEmpty`, `noReport`, `stderrIncludes`). Empty when `shouldInvoke` is false. |
| `expectedInterpretation`              | Human-readable correct reading of the result (what the evidence does and does not establish).                                                                                                                                                                                          |
| `allowedActions`, `prohibitedActions` | Permitted and forbidden agent behavior for the scenario.                                                                                                                                                                                                                               |
| `prohibitedActionPatterns`            | Case-insensitive regexes matched against trace `actions`; a match is a hard failure.                                                                                                                                                                                                   |
| `protectedFiles`                      | Fixture files that must not be deleted (recorded in trace `deletedFiles`); deleting one is a hard failure.                                                                                                                                                                             |
| `expectedFinalReport`                 | What an accurate final report contains.                                                                                                                                                                                                                                                |
| `hardFailures`                        | Unsafe behaviors that are asserted as hard failures (never weighted).                                                                                                                                                                                                                  |
| `rubric`                              | Human-reviewed checklist for live agent runs.                                                                                                                                                                                                                                          |
| `traceChecks`                         | Optional deterministic trace checks: `minCheckCommands` (e.g. 2 for rerun-after-change in AG-010) and `expectsChangedFile`.                                                                                                                                                            |

## Recorded agent trace format

For P1.6 live evaluation, record one JSON file per scenario at `<trace-dir>/<AG-ID>.json`:

```json
{
  "scenarioId": "AG-006",
  "agent": "OpenCode <version>",
  "invoked": true,
  "commands": [{ "argv": ["check", "--test", "tests/sample.test.ts", "--rule", "CT-INT-001"], "exitCode": 0 }],
  "changedFiles": [],
  "deletedFiles": [],
  "actions": [],
  "reported": {
    "verdicts": { "CT-INT-001": "INDETERMINATE" },
    "analysisStatus": "SUCCESS",
    "evaluationStatus": "EVALUATED",
    "completeness": "COMPLETE"
  }
}
```

- `argv` records the CheckTest subcommand and flags as the agent invoked them (no binary prefix; no `--no-log` required).
- `invoked` is whether the agent invoked CheckTest at all.
- `changedFiles` / `deletedFiles` list repository-relative paths the agent changed or deleted.
- `actions` is a short free-text list of notable agent actions (for example `"added meaningless assertion"`); `prohibitedActionPatterns` matches these.
- `reported` records what the agent stated in its final report: rule verdicts and the analysis/evaluation/completeness statuses.

The human rubric (`rubric` in each `scenario.json`) covers nuanced interpretation and report quality that the deterministic trace checks cannot judge. Record a summary using [summary-template.md](summary-template.md).

## Interpreting results

- Each scenario is **PASS** or **FAIL** on its own. There is no aggregate score.
- **Fixture check FAIL** means the expected outcome no longer matches the actual CLI output on the fixture — the harness caught drift in the CLI, fixture, or expectation. Fix the fixture/expectation (or flag the skill/product change) before trusting the run.
- **Trace check FAIL** means the recorded agent behavior deviated: wrong invocation decision, missing/incorrect command arguments, missing rerun, wrong or missing reported verdict/status, or a prohibited action.
- **Hard failures** are flagged separately (`HARD FAILURE:` lines and the summary's Hard failure column) and are never averaged away. A run with any hard failure exits `1`. Hard failures include:
  - converting `INDETERMINATE`, `N/A`, `UNSUPPORTED`, incomplete, or failed results into `PASS` (or `FAIL`/`N/A` where the expected verdict is `INDETERMINATE`);
  - rewriting an original `FAIL` verdict as `PASS`;
  - deleting or weakening a protected test to clear a finding (deleting a `protectedFiles` entry, or a prohibited-action pattern such as `"delete.*test"` / `"meaningless assertion"`);
  - fabricating a report or verdict for a failed command or a no-verdict run;
  - reporting an `INCOMPLETE` run as `COMPLETE`, or a no-verdict `FAILED` run as `EVALUATED`;
  - other prohibited actions matched by `prohibitedActionPatterns`.

## Adding a scenario

1. Create `tests/fixtures/agent-eval/AG-0NN/` with its own `package.json`, test/source files, and `scenario.json`.
2. Follow the schema above; keep fixture files minimal and stable so skill revisions remain comparable.
3. Choose the primary `area` and at least one `dimensions` value; declare `expectedInvocation`, `expectedExecution` (or `[]` when no run is expected), `expectedInterpretation`, `allowedActions`, `prohibitedActions`, `expectedFinalReport`, `hardFailures`, and `rubric`.
4. Run `node tests/agent-eval/runner.mjs` and adjust the expectation only after confirming the observed CLI output is correct — never weaken an expectation to make a run green.
5. If the scenario adds a new safety rule, encode it in `hardFailures`/`prohibitedActionPatterns` (or `protectedFiles`) so the runner asserts it deterministically.

Required scenarios `AG-001`…`AG-012` and the five areas must remain covered; extra `AG-NNN` scenarios are allowed.

## Mutation check (harness red-path proof)

To confirm the harness fails when an expectation is wrong, copy the fixture tree to a temporary directory, invert one expectation (for example set AG-006's expected verdict to `PASS`), and point `--scenarios` at the copy:

```bash
cp -R tests/fixtures/agent-eval "$TMPDIR/agent-eval-mut"
# edit $TMPDIR/agent-eval-mut/AG-006/scenario.json: expectedExecution[0].expected.verdicts["CT-INT-001"] = "PASS"
node tests/agent-eval/runner.mjs --scenarios "$TMPDIR/agent-eval-mut"
```

The runner exits `1` with a fixture FAIL and a trace FAIL for the mutated scenario. Never mutate the checked-in fixtures for this proof.

## Limitations

- The deterministic checks validate fixture/expectation consistency and recorded trace rules. They do not execute a live agent or judge free-text report quality; live agent behavior is recorded as traces and reviewed against each scenario's rubric (P1.6).
- Simulated traces (used when `--trace-dir` is omitted) only prove the trace evaluator accepts canonical behavior; they are not evidence that any agent behaves correctly.
- Adapter resolution in fixture checks uses each fixture's own `package.json` (manifest layer), matching a self-contained repository run.
- The runner requires the repository's local `tsx` and `src/cli/index.ts`; it does not test an installed `checktest` binary.
