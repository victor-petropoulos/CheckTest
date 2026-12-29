# CheckTest

Static test-quality analysis: deterministic evidence collector + rule engine.

CheckTest inspects a single test file without running it. It collects assertion evidence from the AST, classifies each declaration, and evaluates rules against the collected evidence. Output is machine-readable (JSON or SARIF 2.1.0) with structured verdicts.

## Why CheckTest exists

Test suites can contain observable weaknesses that are hard to find consistently by manual review alone: a test with no assertion, an assertion nested where static analysis cannot prove it runs, or an assertion that depends on a mock whose interception cannot be verified. CheckTest collects deterministic, evidence-backed signals about those properties so a reviewer or an agent can see what the tests in a file actually establish — and what cannot be established — instead of guessing.

It is an evidence collector and rule engine, not a judge. Every verdict rests on recorded evidence that carries its provenance (`DIRECT`, `DERIVED`, `EXTERNAL`), availability (`KNOWN`, `UNKNOWN`, `NOT_APPLICABLE`), and completeness (`COMPLETE`, `PARTIAL`, `UNAVAILABLE`), so a `PASS` or an `INDETERMINATE` is a fact you can defend. The engine is deterministic: the same input and configuration produce the same report bytes, and no LLM decides a verdict.

## What it does

- **Static source analysis (no execution).** Reads one test file (`--test`), collects assertion evidence from the AST, and classifies each test declaration. `--type` is declared by you and never inferred from the file.
- **Rule evaluation.** Evaluates registered rules against normalized evidence and returns one of four verdicts per finding: `PASS`, `FAIL`, `INDETERMINATE`, or `N/A`. Ten rules are registered today — seven integrity checks, one coverage check, one mutation-score check, and one external-artifact freshness check. The [rule catalog](./docs/rules/catalog.md) is the canonical inventory (generated; CI checks it for drift).
- **Imported external evidence (parse-only).** Attaches coverage reports (`--coverage-report`), Stryker mutation reports (`--mutation-report`, file-level only), and Jest `--json` reports (`--jest-report`, advisory flaky signal). CheckTest parses these artifacts; it never produces them.
- **Reports.** JSON (default), SARIF 2.1.0, a self-contained offline HTML report, and a concise Markdown summary; optional baseline comparison in the HTML/Markdown views; optional provenance manifest sidecar.
- **Read-only probes.** `doctor` (environment and adapter dispatch), `plan` (which rules a file can satisfy and what external evidence they need), and `explain` (a rule's full metadata).

Source analysis and imported artifacts are separate: an assertion count comes from the file's AST (`provenance: DIRECT`), while coverage and mutation scores come from reports produced by other tools (`provenance: EXTERNAL`) and are only usable when a declared revision matches the analyzed revision.

## What it does not do

- It does not execute tests, run a test runner, or run Stryker or any coverage tool. The analyzed file is never run.
- It does not prove that an application is correct, that a test covers all functional requirements, or that a test detects every relevant defect.
- It does not produce a universal test-quality score, grade, or percentage.
- It does not replace code review, test execution, coverage analysis, mutation testing, or engineering judgment.
- It does not rewrite or fix tests.
- It does not infer semantic redundancy or flakiness from textual resemblance; the only flaky signal is advisory, derived from an external Jest report, and never gates a verdict.
- It does not treat every unknown or unsupported construct as a failure: missing, partial, or unsupported evidence yields `INDETERMINATE` or `UNKNOWN`, never a fabricated zero or a `PASS`.
- It is not a merge gate: exit codes describe analysis outcomes, and CI policy on top of its output is a separate decision.

Known gaps and intentional boundaries (control flow, cross-file helpers, runtime I/O, per-test framework detection, and more) are enumerated in [docs/limitations.md](./docs/limitations.md).

## Supported languages and frameworks

**TypeScript / JavaScript** (`typescript-jest-adapter`):

- **Jest**: runtime import from `jest` or an `@jest/*` subpath that ships runtime code.
- **Vitest**: runtime import from `vitest` or `vitest/*`; a bare `vi.<name>(...)` call is also a Vitest signal.
- **Bun**: import from `bun:test` → framework `bun`, `derived: false`; never re-labeled as Jest or Vitest.
- **Derived fallback**: bare `it`/`test` + `expect` with no import → inferred as Jest; bare `describe`/`it`/`test` without `expect` → `mocha` ([limitations §22](./docs/limitations.md#22-mocha-class-bare-global-derivation)).
- **Supertest chains**: `request(app).<method>(...).expect(...)` → `supertest-expect-status` / `supertest-expect-body` ([supported syntax](./docs/supported-syntax.md#supertest-http-assertion-chains)).
- **JSX in `.js`**: JSX tags parse via `ts.ScriptKind.JSX` with a TS fallback on diagnostics.
- Framework-unknown or mixed-framework files are `UNSUPPORTED` (`UNKNOWN_FRAMEWORK` / `MIXED_FRAMEWORK`); other frameworks are not auto-detected or adapted ([limitations §31](./docs/limitations.md), [§42](./docs/limitations.md)).

**Python** (`python-pytest-adapter`):

- `pytest` and `unittest`, statically collected (the file is never executed). The native `tree-sitter` + `tree-sitter-python` parser is declared under `optionalDependencies` and may be skipped at install; when absent the adapter falls back to the `python3` stdlib-ast parser ([limitations §23](./docs/limitations.md)).
- Literal `@pytest.mark.parametrize` lists expand to `parametrize_case_count` / `parametrize_cases` (stacked literal decorators multiply); same-file custom assertion helpers count `+1`; an unknown simple-name call emits an `unresolved call` signal ([supported-syntax Python](./docs/supported-syntax.md#python), [limitations §44/§45](./docs/limitations.md)).

See [supported syntax](./docs/supported-syntax.md) for the 46 recognized assertion forms, declaration forms, and [framework detection](./docs/supported-syntax.md#framework-detection) rules, and [docs/limitations.md](./docs/limitations.md) for declared gaps. Coverage rule CT-COV-001 is Active; with an explicit `--coverage-map` it evaluates mapped coverage ([limitations §14](./docs/limitations.md)).

# Install

The package is published on npm as `checktest-cli`. Check the current published version with `npm view checktest-cli version`.

### npm

```sh
npm install -g checktest-cli
checktest --help
```

Without a global install:

```sh
npx checktest-cli check --test path/to/your.test.ts --type UNIT
```

The npm tarball ships `.agents/skills/using-checktest/SKILL.md` — see [For AI agents (skill file)](#for-ai-agents-skill-file).

### pnpm

```sh
pnpm add -g checktest-cli
```

Without a global install:

```sh
pnpm dlx checktest-cli check --test path/to/your.test.ts --type UNIT
```

The npm tarball ships `.agents/skills/using-checktest/SKILL.md` — see [For AI agents (skill file)](#for-ai-agents-skill-file).

### From source

```sh
git clone https://github.com/victor-petropoulos/CheckTest.git
cd CheckTest
npm install
npm run build
node dist/src/cli/index.js check --test path/to/your.test.ts --type UNIT
```

Note: the repository uses npm (`package-lock.json` is committed); the entry point is `dist/src/cli/index.js`. There is no pnpm or corepack step — CheckTest is npm-based.

### Updating an existing npm install

```sh
npm install -g checktest-cli@latest
```

or, for a local dependency:

```sh
npm install checktest-cli@latest
```

Verify with `checktest --version` and `npm view checktest-cli version`. To pin a specific release, install `checktest-cli@<version>`; list available versions with `npm view checktest-cli versions`.

### For AI agents (skill file)

The npm tarball ships `.agents/skills/using-checktest/SKILL.md` inside the installed package. npm does not install it into any agent's skills directory, and the CLI never writes to your agent config. `checktest doctor` reports the exact path under the `agentSkill` probe (text output or `doctor --json`).

```sh
cp node_modules/checktest-cli/.agents/skills/using-checktest/SKILL.md ~/.config/opencode/skills/using-checktest/SKILL.md
```

Use `npm root -g` instead of `node_modules/checktest-cli` for a global install, or copy into `.agents/skills/using-checktest/SKILL.md` in your repo. Create the destination directory first if it does not exist.

# Requirements

- Node **18** or newer to run the published CLI (`engines` in `package.json`); the repository develops against Node **24** (`.nvmrc`).
- npm — the repository uses npm (`package-lock.json`), not pnpm.
- Git.
- For repositories using the Python analysis path, Python 3 plus the relevant testing tooling (pytest / unittest) may also be required.

## Quick start

### Analyze a test file

`check` is the default subcommand:

```sh
checktest check --test path/to/your.test.ts --type UNIT
```

`--type` is declared by you and never inferred from the file; the default `UNKNOWN` leaves applicability undecided and yields `INDETERMINATE`.

From a clone of this repository, the same command against a fixture is:

```sh
checktest check --test examples/agent-workflow/fixtures/sample.ts --type UNIT
```

The report is written to stdout as JSON. Add `--format sarif` for SARIF 2.1.0, `--format html` for an offline HTML report you open locally, or `--format markdown` for a concise shareable summary (see [docs/report-viewer.md](./docs/report-viewer.md)).

Read-only probes help before or after a run:

```sh
checktest plan --test path/to/your.test.ts --type UNIT   # which rules can run, and what external evidence they need
checktest doctor --test path/to/your.test.ts             # how the adapter is dispatched
```

### What you should see

The default JSON report for the fixture above (exit code `0`). Trimmed excerpt of the real output — `...` marks omitted fields:

```json
{
  "test": { "id": "examples/agent-workflow/fixtures/sample.ts", "name": "sample.ts", "type": "UNIT" },
  "analysisStatus": "SUCCESS",
  "evaluationStatus": "EVALUATED",
  "completeness": "COMPLETE",
  "...": "...",
  "evidence": {
    "assertion_count": {
      "value": 1,
      "availability": "KNOWN",
      "provenance": "DIRECT",
      "source": "typescript-jest-adapter",
      "coverage": { "status": "COMPLETE", "...": "..." },
      "evidenceStrength": "EXECUTION_ESTABLISHED"
    },
    "...": "..."
  },
  "ruleResults": [
    {
      "rule_id": "CT-INT-001",
      "result": "PASS",
      "reason": "CT-INT-001: assertion_count=1 >= 1",
      "evidence": ["assertion_count"],
      "test_id": "examples/agent-workflow/fixtures/sample.ts#it@2:0",
      "evidenceStrength": "EXECUTION_ESTABLISHED",
      "provenance": "DIRECT",
      "availability": "KNOWN",
      "completeness": "COMPLETE",
      "ruleVersion": "1.0",
      "evaluation": { "applicability": "APPLICABLE", "sufficiency": "SUFFICIENT" },
      "...": "..."
    }
  ],
  "schemaVersion": "0.6",
  "run_identity": { "id": "run:c79554d73ea3e12d", "revPinned": false },
  "summary": { "total": 1, "pass": 1, "fail": 0, "indeterminate": 0, "not_applicable": 0, "failed": 0 }
}
```

What each part means:

- **Rule and verdict**: rule `CT-INT-001` (assertion-required) evaluated `assertion_count = 1` against "pass at least 1" → `PASS`.
- **Test identity**: `examples/agent-workflow/fixtures/sample.ts#it@2:0` — `<file>#<declaration>@<line>:<index>`, deterministic per analysis and not edit-stable.
- **Evidence**: `assertion_count` value `1`, `availability: KNOWN` (the collector could decide the value), `provenance: DIRECT` (read from the AST, not from an external tool), `evidenceStrength: EXECUTION_ESTABLISHED` (a straight-line assertion runs when the test runs), coverage `COMPLETE`.
- **Evaluation and exit code**: `evaluationStatus: EVALUATED` means the engine reached a verdict; exit code `0` means a verdict was reached — not that the verdict was `PASS` (a `FAIL` also exits `0`).

The full envelope and the HTML/Markdown presentations are in [docs/report-viewer.md](./docs/report-viewer.md) and [docs/reporting-contract.md](./docs/reporting-contract.md).

## Understanding results

Each rule result is one of four verdicts ([docs/evaluation-model.md](./docs/evaluation-model.md) §2):

| Verdict         | Meaning                                                                                                                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PASS`          | Sufficient evidence was evaluated and the rule condition was satisfied.                                                                                                                                                   |
| `FAIL`          | Sufficient evidence was evaluated and the rule condition was not satisfied. A FAIL requires complete evidence for the rule's declared scope; a sub-threshold count from an incomplete scan is a floor, not a measurement. |
| `INDETERMINATE` | The rule applies, but the available evidence is missing, incomplete, ambiguous, stale, or unsupported — a conclusive PASS or FAIL is prevented.                                                                           |
| `N/A`           | The rule does not apply to the test being evaluated — a mismatch between two concrete test types.                                                                                                                         |

Analysis conditions are separate from verdicts and are never collapsed into one status:

- `analysisStatus` — `SUCCESS`, `UNSUPPORTED`, or `FAILED`.
- `evaluationStatus` — `EVALUATED` or `FAILED`; `FAILED` means no verdict was reached and is never a rule FAIL.
- `completeness` — `COMPLETE`, `INCOMPLETE`, or `NOT_APPLICABLE`.
- Evidence records carry `availability` (`KNOWN`, `UNKNOWN`, `NOT_APPLICABLE`), `coverage.status` (`COMPLETE`, `PARTIAL`, `UNAVAILABLE`), and `evidenceStrength` (`EXECUTION_ESTABLISHED`, `SYNTAX_OBSERVED`, `UNSUPPORTED`).

Missing, partial, stale, ambiguous, or unsupported evidence is never presented as a positive finding: it produces `INDETERMINATE` (or the rule's declared policy), never a fabricated zero or PASS. An omitted `evidenceStrength` must not be read as `EXECUTION_ESTABLISHED`. Exit code `0` means a verdict was reached — not that the verdict was `PASS` (a `FAIL` also exits `0`). Full semantics: [docs/evaluation-model.md](./docs/evaluation-model.md) and [docs/reporting-contract.md](./docs/reporting-contract.md).

## Usage

```sh
checktest [check] --test <path> [--type <TYPE>] [--rule <id>] [--format <fmt>] [--config <path>]
```

Subcommands: `check` (default), `doctor`, `explain`, `plan`, `baseline <create|update|validate|compare>`, `mutation-sandbox init`. `checktest --help` prints the full, authoritative flag reference for every command; `checktest --version` prints the version.

### Common flags

| Flag                  | Description                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------- |
| `--test <path>`       | Path to the test file to analyze (required)                                                                 |
| `--type <TYPE>`       | Declared test type: `UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`, `UNKNOWN` (default `UNKNOWN`)    |
| `--rule <id>`         | Rule to evaluate (repeatable; default `CT-INT-001`); naming a `draft` rule opts in to it                    |
| `--all-rules`         | Evaluate every ACTIVE registered rule in one run (draft rules stay excluded unless also named via `--rule`) |
| `--format <fmt>`      | Report format: `json` (default), `sarif`, `html`, or `markdown`                                             |
| `--adapter <id>`      | Adapter to dispatch with (default: resolved via flag > manifest > extension)                                |
| `--framework <name>`  | Declared framework for the analyzed file, beating detection; unknown values fail closed as `UNSUPPORTED`    |
| `--baseline <path>`   | Baseline file to compare against; explicit-only, `--format html`/`markdown` only (view-only)                |
| `--config <path>`     | Explicit config file (`checktest.config.json`); no implicit discovery                                       |
| `--no-log`            | Do not write `.checktest/` run logs or update `.gitignore` for this invocation                              |
| `--provenance <path>` | Write a provenance manifest JSON sidecar to `<path>` (single path, not repeatable)                          |

External-evidence flags: `--coverage-report <path>`, `--coverage-map <from>=<to>`, `--per-test-run`, `--per-declaration-coverage`, `--source-revision <rev>`, `--mutation-report <path>`, `--mutation-source-revision <rev>`, `--jest-report <path>`, `--jest-source-revision <rev>` (see Coverage, Mutation testing, and Jest advisory flaky signal below). Logging flags: `--log-max <bytes>`, `--log-retention <N>` (see Run logs below).

### Config file

Config is explicit-only: pass `--config <path>`; there is no implicit discovery of `checktest.config.json`.

Top-level keys are `rules`, `sourceRevision`, `frameworkOverride`, and `policy`. Unknown top-level keys are rejected, and `sourceRevision`/`frameworkOverride` must be strings. `policy` is the optional policy contract v1 section (`docs/policy-contract.md`); when absent there is no policy layer. The explicit `--framework` flag beats `frameworkOverride`. Each rule entry is an override with the keys `enabled`, `thresholds` (`{ passAtLeast?, failAtMost? }`), `severity` (`'error' | 'warning' | 'info'`), `execution_proof`, and `mock_dependency_flag`:

```json
{
  "rules": {
    "CT-INT-001": {
      "enabled": false,
      "severity": "warning"
    }
  }
}
```

- Precedence: CLI `--source-revision` beats config `sourceRevision`.
- Thresholds are not configurable for every rule: rules with inert thresholds (for example CT-COV-001) reject a `thresholds` override with an explicit error, and local-decision rules reject thresholds with a distinct message.
- Configuration can change thresholds, severity, and enabled state; it never changes evidence semantics.

### Baselines

`checktest baseline <create|validate|compare|update>` manages a saved, versioned reference JSON file (baseline format v1). A baseline is a separate local artifact — not a run log and not a report variant; `check` never creates or updates one.

```sh
checktest baseline create   --test <file> --type UNIT [--baseline <path>] [--repository-id <id>]
checktest baseline validate [--baseline <path>]
checktest baseline compare  --test <file> --type UNIT [--baseline <path>] [--repository-id <id>]
checktest baseline update   --test <file> --type UNIT [--baseline <path>] [--repository-id <id>]
```

- `create` analyzes and writes a new baseline, refusing an existing target; `update` replaces an existing valid baseline atomically (temp file → validate → rename); `validate` and `compare` are strictly read-only.
- `--baseline <path>` defaults to `.checktest/baseline.json`; there is no implicit discovery, and a missing file is an explicit error (never an empty baseline). `--repository-id <id>` is caller-supplied (never inferred from git, clock, or filesystem), recorded by `create`/`update`, used as the current-side identity for `compare`, and rejected for `validate`. `--json` emits a machine-readable payload (`kind: "baseline"`).
- `compare` evaluates a comparability gate (`COMPARABLE`, `PARTIAL`, or `NOT_COMPARABLE`) and reports the 9 comparison categories; any incompatible comparability input yields `NOT_COMPARABLE` with no delta, any unknown input yields `PARTIAL`, `FAIL → INDETERMINATE` is `newly indeterminate` (never `resolved`), and no delta is forced across incompatible runs.
- Exit codes: `0` on success (including `compare`'s explicit `NOT_COMPARABLE`), `1` on usage error, `2` on a missing/unreadable/invalid/unsupported baseline, no matching adapter, or a write failure.
- `.gitignore` note: run logging auto-appends `.checktest/` to the repository `.gitignore`, so a baseline at the default path is ignored by git unless the repository adds an explicit negation (for example `!.checktest/baseline.json`) or you pass `--baseline <path>` outside `.checktest/`. Baseline operations never edit `.gitignore`.

Current limits are in [docs/limitations.md](./docs/limitations.md) §50.

### Coverage

Supported inputs: Istanbul JSON, c8 JSON, per-test-run derived shape, and raw vitest `coverage-final.json` (flat Istanbul map, shape A) — parsed natively; malformed shape-A entries fail closed to `UNKNOWN`, never a zero-coverage `KNOWN`. See [docs/limitations.md](./docs/limitations.md) §25 for accepted shapes, freshness, and file-identity matching, and [supported syntax](./docs/supported-syntax.md#coverage-formats) for adapter-specific matching rules.

Per-declaration coverage is opt-in via `--per-declaration-coverage` (default off; requires `--coverage-report`): Tier 1 yields a numeric KNOWN covered-line count only when every precondition holds (`--per-test-run` attestation, a declared `--source-revision` equal to the analyzed revision, a KNOWN+COMPLETE mapped target, self-coverage, and exactly one declaration in the analyzed file); Tier 2/3 report availability `UNKNOWN` with no numeric value (missing is not zero). Coverage evidence is run-scoped file-level linkage reported per declaration — it is not per-test execution causality proof ([limitations §43](./docs/limitations.md#43-per-declaration-coverage-attribution-behind-a-flag)). Semantics: [docs/evaluation-model.md](./docs/evaluation-model.md).

### Jest advisory flaky signal

Attach an external Jest `--json` report — produced by your own Jest run (Jest is NOT a CheckTest dependency) — with `--jest-report <path>` and declare its revision with `--jest-source-revision <rev>`. The provider (`applyJestReport` in `src/providers/jest.ts`) attaches an optional, present-only advisory `flaky_signal` record to per-declaration evidence ([ADR-049](./docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md)):

- **Advisory only.** The record never gates a rule verdict, never changes `evaluationStatus`, and never changes an exit code. It is a hint, not a finding.
- **An inference, not a measurement.** A within-report disagreement is derived stop-on-pass style: a test with `status: 'passed'` and `invocations > 1` implies an earlier invocation failed (jest-circus only re-runs while failing). `retryReasons[]` is enrichment-only and is not read.
- **Supported shape: jest 29.7.0 `--json` only.** Unknown-shape or other-major reports degrade to `INDETERMINATE` — never a crash, never a fabricated signal, never a zero.
- **Freshness.** A `--jest-source-revision` that mismatches the analyzed revision (or is `unknown`) yields `UNKNOWN` — no stale signal. Cross-revision joins are not supported.
- **Identity is a title join, never guessed.** Duplicate titles, multiple assertion rows sharing a (file, title) key, and `it.each` row titles all yield `INDETERMINATE`. Declaration line ids drift on source edits, so do not persist or join `flaky_signal` records across revisions by line id.
- **Degrade-safe.** A missing, unreadable, or malformed report leaves the envelope untouched. No `--jest-report` means no record and no key (present-only).

### Multi-rule reports

Repeating `--rule` evaluates several rules against one test file in a single run (single-file scope):

```sh
checktest --test file.test.ts --rule CT-INT-001 --rule CT-COV-001
```

The envelope keeps all single-rule keys, aggregates the top-level `ruleResults`/`summary` across all named rules, and adds a `rules[]` array with one entry per named rule carrying that rule's own `ruleResults`/`summary`. `rules` is present only when more than one rule was named; a single `--rule` (or the default) keeps the single-rule envelope unchanged. With `--format sarif`, a multi-rule run emits one SARIF `run` per named rule, in named order. DRAFT rules stay excluded by default — naming a rule id via `--rule` is the opt-in; `--all-rules` evaluates every ACTIVE registered rule. There is no `--ruleset`. Field semantics: [docs/reporting-contract.md](./docs/reporting-contract.md) §4.5 Findings.

### Mutation testing

**Status: file-level only.** The mutation attribution go/no-go decision record (ADR-046) records a **NO-GO** for per-test / per-declaration mutation attribution in all phases until reopened. Mutation evidence remains file-level: the Stryker provider attaches one `mutation_score` record per source file, and CT-MUT-001's verdict is file-level — it appears in `ruleResults` with no `test_id`, and its `rationale` states that no per-declaration attribution is claimed. Suite-level mutation results are never evidence that a particular test killed a mutant. Reopening requires a producer that emits a deterministic, revision-pinned per-mutant artifact naming covering test IDs and killing test IDs, with the named test as the sole variable, plus a new owner ruling.

Attach an external Stryker mutation report and evaluate CT-MUT-001 against it:

```sh
npx stryker run --reporters json
checktest check --test <file> --mutation-report <path> --mutation-source-revision <rev>
```

- `--mutation-report <path>` attaches the external Stryker mutation report JSON (schema v1/v2).
- `--mutation-source-revision <rev>` declares the revision the report was produced against (valid git rev or `unknown`). Pass the full `git rev-parse HEAD` (40-hex), never an abbreviated SHA: a short SHA passes flag validation but mismatches the analyzed full revision.
- Freshness: the report is usable only when the declared revision matches the analyzed git HEAD; a mismatch or missing flag yields `INDETERMINATE` (CT-MUT-001), never `FAIL` from a stale or missing report.
- CT-MUT-001: PASS ≥ 0.5 / FAIL < 0.5 on `mutation_score`, only when freshness is established. CT-MUT-001 applies to `UNIT` and `COMPONENT` tests only (`UNKNOWN` type ⇒ `INDETERMINATE`).
- `--coverage-map <test>=<source>` maps the analyzed test file to the mutated source file so the file-level `mutation_score` record resolves (`applyMutationReport` in `src/providers/mutation.ts`); unmapped ⇒ `UNKNOWN` (`no mutation data for <file>`) ⇒ CT-MUT-001 `INDETERMINATE`.

#### Mutation sandbox

`checktest mutation-sandbox init [--dir <repo-root>]` prepares a safe working area for external Stryker mutation testing: it creates a gitignored `.checktest-sandbox/` directory and writes a Stryker config bound to it (`tempDirName` inside the sandbox, `inPlace: false`). Run Stryker there, then attach the produced report with `--mutation-report`.

```sh
checktest mutation-sandbox init
npx stryker run .checktest-sandbox/stryker.config.json
checktest check --test <file> --mutation-report reports/mutation/mutation.json --mutation-source-revision <rev>
```

CheckTest never runs Stryker; the helper only prepares the sandbox and prints the required `.gitignore` line. For a foreign repository the foreign `.gitignore` is never modified silently — add the printed `.checktest-sandbox/` line yourself. No enforcement is claimed. See [docs/limitations.md](./docs/limitations.md) §37.

The config goes as a positional argument: stryker 10.1.1 rejects `--configFile` (`error: unknown option '--configFile'`), and the JSON report lands at Stryker's default `reports/mutation/mutation.json`.

##### Opt-in run recipe (no schedule)

On-demand end-to-end sequence for this repository (no workflow, schedule, or cron — CheckTest never runs Stryker itself):

```sh
checktest mutation-sandbox init
npx stryker run .checktest-sandbox/stryker.config.json --testRunner jest --mutate "src/core/coverage-math.ts" -c 1
REV=$(git rev-parse HEAD)
checktest check --test tests/core/coverage-math.test.ts --type UNIT --rule CT-MUT-001 \
  --mutation-report reports/mutation/mutation.json \
  --coverage-map "tests/core/coverage-math.test.ts=src/core/coverage-math.ts" \
  --mutation-source-revision "$REV"
```

- The sandbox config carries no `testRunner`/`mutate` by design (`buildStrykerConfig` in `src/sandbox/init.ts`) — both are supplied on the command line and are project-specific; substitute your own runner and mutate scope elsewhere.
- `--type UNIT` + `--rule CT-MUT-001`: the default rule is CT-INT-001, and CT-MUT-001 applies to UNIT/COMPONENT tests only (UNKNOWN type ⇒ INDETERMINATE).
- The report is read-only external evidence; a report with a mismatched or missing revision stays `UNKNOWN`/`INDETERMINATE` (never a zero score). Full contract: [docs/limitations.md](./docs/limitations.md) §41.

### Run logs

Every `check` run that produces a report (the verdict path, exit 0 or 2, and the no-adapter exit-2 envelope) is logged by default: the full report JSON is written byte-for-byte to `.checktest/runs/<UTC-compact>-<pid>-<rand6>.json` and one pointer line is appended to `.checktest/index.jsonl`. On the first logged run, `.checktest/` is appended to the repo-root `.gitignore` (idempotently, with the `# CheckTest run logs (per-run, gitignored)` marker comment), so the log directory stays out of versioned history. Usage-error and crash exits (exit 1) never log — no report exists on those paths.

Logging is on by default. `--no-log` opts out of both the run write and the `.gitignore` append for that invocation; it does not affect `--provenance`, which stays independent. The log root is the invocation directory; set `CHECKTEST_LOG_DIR` to an absolute path to log elsewhere (tests, CI, read-only file systems).

Log writes are best-effort: a write or prune failure emits a `checktest: warning: ...` line on stderr and leaves the run's exit code, verdict, stdout and report schema unchanged. Retention is unlimited by default; opt in to bounding the directory with `--log-retention <N>` (keep the newest N runs) or bound one file with `--log-max <bytes>` (oversized reports log a truncation stub). Both flags are opt-in. See [docs/limitations.md](./docs/limitations.md) §46.

Inspect the effective log dir with `checktest doctor --json` (env mode): its `logDir` object reports `path`, `exists`, `runCount` and `lastRunAt`, resolved against `CHECKTEST_LOG_DIR` when set.

The same env-mode payload carries an `agentSkill` probe (`probeAgentSkill` in `src/cli/index.ts`) for the bundled agent skill: `status: "present"` with the absolute `path` to `.agents/skills/using-checktest/SKILL.md`, or `status: "absent"` with a `remediation` hint to copy the bundled skill into your agent's skills directory. The human-readable `checktest doctor` output prints an `Agent skill:` line with the same information.

### Discoverability

Three read-only commands orient a new user without running an evaluation:

- `checktest doctor [--json] [--test <path>] [--adapter <id>] [--config <path>]` — environment probe (manifests, registered adapters and capabilities, config validity) and adapter-dispatch probe for one file. Exit `0` on diagnostic success, `2` when dispatch is unresolvable, `1` on usage error.
- `checktest plan --test <path> [--type <TYPE>] [--json]` — classifies which ACTIVE rules the file can satisfy (source-satisfiable vs missing external evidence, with the flags each needs), lists the source-satisfiable rule ids and one advisory suggested check command. Runs no evaluations and writes no report. Exit `0` on success (including zero ACTIVE rules), `2` when dispatch is unresolvable, `1` on usage error.
- `checktest explain --rule <id> [--json]` — prints a registered rule's full metadata (meaning, applicability, required evidence, evaluation, severity, status, rationale, limitations, docs URL) without analyzing a file. Exit `0` on success, `1` on a missing or unregistered `--rule`.

Human-readable `doctor --test <path>` output:

```text
checktest doctor (dispatch)
Test: ./your.test.ts
Adapter: typescript-jest-adapter (manifest) resolved
```

### Rule lifecycle and applicability

Rule status is one of `active` (evaluated by default), `draft` (excluded by default; opt in via `--rule <id>`), or `deprecated` (still evaluated and reported until removal; reports carry `deprecatedSince`). All ten registered rules are currently active; no draft or deprecated rule is registered. `src/rules/ct-demo-001.ts` is an unregistered N/A-path stub used only in tests — it is not a shipped rule. `src/rules/ct-dup-001.ts` is an unregistered DRAFT prototype (NOT a production capability). See the [rule catalog](./docs/rules/catalog.md) and [docs/evaluation-model.md](./docs/evaluation-model.md) §4.

`--type` is caller-declared and never inferred from a file (default `UNKNOWN`; `UNKNOWN` yields `INDETERMINATE`, never `N/A`). Each rule declares `applies_to`, and `registerRule` rejects any declared/derived mismatch, so a registered rule never ships outside its category's allowed set: integrity and coverage rules allow `UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`; mutation rules allow `UNIT` and `COMPONENT` only. See [docs/evaluation-model.md](./docs/evaluation-model.md) §3.

### Running all ten rules on one file

`--all-rules` evaluates every ACTIVE registered rule in one run (DRAFT rules stay excluded unless also named via `--rule`; there is no `--ruleset`). To emit a separate single-rule report per rule instead, loop over the ids:

```sh
for rule in CT-INT-001 CT-INT-003 CT-INT-004 CT-INT-005 CT-COV-001 CT-MUT-001 CT-FRESH-001 CT-INT-006 CT-DET-001 CT-EXC-001; do
  echo "== $rule =="
  checktest --test path/to/file.test.ts --rule "$rule" \
    --coverage-report coverage.json \
    --coverage-map "path/to/file.test.ts=path/to/src/file.ts"
done
```

Separate invocations each emit their own single-rule report with its own summary; verdicts are not aggregated across runs. One invocation with several `--rule` flags emits one report whose top-level `ruleResults`/`summary` aggregate across all named rules, with per-rule sub-reports under `rules[]` — see [Multi-rule reports](#multi-rule-reports).

## Reports and examples

`check` writes one report per run to stdout. `--format` selects the presentation:

| Format           | Content                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json` (default) | Authoritative wire envelope (`schemaVersion` 0.6): test identity, analysis/evaluation status, evidence, `ruleResults`, `testResults`, `summary`, `run_identity`, `config` |
| `sarif`          | SARIF 2.1.0; a multi-rule run emits one SARIF `run` per named rule                                                                                                        |
| `html`           | A single self-contained offline HTML report you open locally                                                                                                              |
| `markdown`       | A concise shareable summary                                                                                                                                               |

`--format html` and `--format markdown` also accept `--baseline <path>` (explicit-only; the comparison is embedded in the rendered report and never alters the JSON/SARIF envelope, rule outcomes, or exit codes).

- Field contract: [docs/reporting-contract.md](./docs/reporting-contract.md).
- Report viewer guide and full examples: [docs/report-viewer.md](./docs/report-viewer.md) — generating and reading the HTML/Markdown views, the full verbatim JSON envelope for the single-declaration fixture above, and the two-declaration fixture (`tests/fixtures/int003-probes/probe-mixed.test.ts`, pinned as the golden `tests/reporters/fixtures/case-26.json`) with commands to reproduce each report yourself.

## Exit Codes

Exit codes describe analysis outcomes, not verdict severities ([docs/exit-codes.md](./docs/exit-codes.md)):

| Code | Meaning                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | At least one test scope reached a rule verdict (`PASS`, `FAIL`, `INDETERMINATE`, or `N/A`). `FAIL` also exits 0; exit code is not a verdict. |
| `1`  | Usage error or runtime crash                                                                                                                 |
| `2`  | No verdict — engine reached no conclusion (e.g. file declares no tests, or no adapter matched the file)                                      |

`doctor` uses `0` = diagnostic success, `1` = usage error (unknown flag / id), `2` = unresolvable dispatch (`doctor --test <path>` with no matching adapter). `explain` uses `0` = rule printed and `1` = missing/unregistered `--rule`; it has no exit-2 case. `baseline` uses `0` = success (including `compare`'s explicit `NOT_COMPARABLE` classification), `1` = usage error, `2` = missing/unreadable/invalid/unsupported baseline, no adapter matched, or write failure.

Exit 2 is the no-verdict bucket, not an error severity. When `check` cannot dispatch an adapter (dispatch throws `UnsupportedDispatchError`), it exits 2 with a diagnostic on stderr. In the default JSON format it also writes a stable no-verdict envelope to stdout (additive, `schemaVersion` 0.6 — no rule verdicts are invented):

```json
{
  "kind": "check",
  "schemaVersion": "0.6",
  "analysisStatus": "UNSUPPORTED",
  "evaluationStatus": "FAILED",
  "completeness": "NOT_APPLICABLE",
  "reasonCode": "NO_ADAPTER_MATCHED",
  "reason": "no adapter matched for <path>; run 'checktest doctor --test <path>' to inspect dispatch, or force an adapter with --adapter <id>",
  "test": { "file": "<path>" },
  "ruleResults": [],
  "testResults": [],
  "summary": { "total": 0, "pass": 0, "fail": 0, "indeterminate": 0, "not_applicable": 0, "failed": 0 }
}
```

A file that resolves an adapter but declares no tests also exits 2; its report is the normal FAILED-evaluation envelope with empty verdict lists. `evaluationStatus: FAILED` here means no verdict was reached (the rule was never evaluated) — never a rule FAIL. With `--format sarif` no envelope is emitted: stdout stays empty and the diagnostic rides stderr, unchanged.

## Agent skill (using-checktest)

The repo ships the `using-checktest` skill — the operating guide for using CheckTest _with_ an AI coding agent (verdict semantics, exit-code honesty, evidence-interpretation rules, common mistakes).

- In-repo path: [`.agents/skills/using-checktest/SKILL.md`](./.agents/skills/using-checktest/SKILL.md) (references: command reference, result interpretation, troubleshooting, worked examples).
- npm installs: the skill file ships in the published `checktest-cli` package (`package.json` `files` includes `.agents/skills`) — find it at `node_modules/checktest-cli/.agents/skills/using-checktest/SKILL.md`.
- Clone-and-build: copy the repo path into your agent's skills directory, e.g. `mkdir -p ~/.agents/skills && cp -r .agents/skills/using-checktest ~/.agents/skills/` (OpenCode: `~/.config/opencode/skills/`; adjust for your agent's convention).

## Documentation map

These documents ship with the public repository and the npm package:

| Doc                                                                                                                    | Content                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| [docs/rules/catalog.md](./docs/rules/catalog.md)                                                                       | Canonical rule inventory: applicability, required evidence, evaluation, limitations, lifecycle, docs URL            |
| [docs/supported-syntax.md](./docs/supported-syntax.md)                                                                 | Recognized assertion forms (46), declaration forms, framework detection, executability, Python depth, input formats |
| [docs/evaluation-model.md](./docs/evaluation-model.md)                                                                 | Verdict, evidence, rule, and applicability model; individual-test centrality; product non-goals                     |
| [docs/reporting-contract.md](./docs/reporting-contract.md)                                                             | Wire contract: JSON envelope, evidence records, findings, SARIF mapping, exit codes, compatibility policy           |
| [docs/exit-codes.md](./docs/exit-codes.md)                                                                             | Exit-code matrix per command, with source anchors                                                                   |
| [docs/report-viewer.md](./docs/report-viewer.md)                                                                       | Local report viewer (HTML/Markdown): generating and reading reports, full JSON examples                             |
| [docs/architecture.md](./docs/architecture.md)                                                                         | Layer map, evaluation lifecycle, adapter/rule/reporting responsibilities                                            |
| [docs/limitations.md](./docs/limitations.md)                                                                           | Known gaps and intentional boundaries (§1–§50)                                                                      |
| [docs/conformance/justified-differences.md](./docs/conformance/justified-differences.md)                               | Per-fixture justified differences across adapters                                                                   |
| [docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md](./docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md) | Decision record: advisory Jest flaky signal                                                                         |
| [.agents/skills/using-checktest/SKILL.md](./.agents/skills/using-checktest/SKILL.md)                                   | Agent skill: operating guide for using CheckTest with an AI coding agent (plus `references/` under the same folder) |
| [examples/agent-workflow/README.md](./examples/agent-workflow/README.md)                                               | Worked agent-workflow examples                                                                                      |
| [examples/ci/README.md](./examples/ci/README.md)                                                                       | Provider-neutral CI wrapper example                                                                                 |
| [examples/ci-integration/README.md](./examples/ci-integration/README.md)                                               | Reproducible CI scenario runs                                                                                       |
| [LICENSE](./LICENSE)                                                                                                   | MIT license                                                                                                         |

## License

MIT. See [LICENSE](./LICENSE). Package metadata lives in `package.json` (`checktest-cli`).
