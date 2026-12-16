# CheckTest

Static test-quality analysis: deterministic evidence collector + rule engine.

CheckTest inspects a single test file without running it. It collects assertion evidence from the AST, classifies each declaration, and evaluates rules against the collected evidence. Output is machine-readable (JSON or SARIF 2.1.0) with structured verdicts.

## Install

```sh
npm i -g checktest-cli
```

From source:

```sh
npm install
npm run build
```

## Usage

```
checktest [check] --test <path> [--type <TYPE>] [--adapter <id>] [--framework <name>] [--rule <id>] [--all-rules] [--format <fmt>] [--coverage-report <path>] [--coverage-map <from>=<to>] [--per-test-run] [--per-declaration-coverage] [--source-revision <rev>] [--mutation-report <path>] [--mutation-source-revision <rev>] [--jest-report <path>] [--jest-source-revision <rev>] [--config <path>] [--no-log] [--log-max <bytes>] [--log-retention <N>]
```

Full `--help` output (verified live):

```
Usage: checktest [check] --test <path> [--type <TYPE>] [--rule <id>] [--format <fmt>] [--config <path>]

  --test <path>   test file to analyze (required)
  --type <TYPE>   declared test type: UNIT | COMPONENT | INTEGRATION | CONTRACT | E2E | UNKNOWN
                  (default UNKNOWN; never inferred from the file)
  --adapter <id>  adapter to dispatch with (default: resolved via flag > manifest > extension, ADR-034)
  --rule <id>     rule to evaluate (repeatable; default CT-INT-001); DRAFT rules are opt-in via --rule; DEPRECATED rules run by default
  --all-rules     evaluate every ACTIVE registered rule (sugar for repeating --rule); DRAFT rules stay opt-in
  --format <fmt>  report format: 'json' | 'sarif' (default json)
  --coverage-report <path>  external Istanbul/c8 coverage report to attach
  --coverage-map <from>=<to>  map analyzed file path to report key (repeatable)
  --per-test-run            mark the coverage report as a single-test-file run (CT-COV-001)
  --per-declaration-coverage attribute per-declaration line_coverage evidence per declaration (Tier 1 numeric under attestation+revision+self-coverage+single-declaration; Tier 2/3 availability UNKNOWN, value undefined; missing != zero); has effect only together with --coverage-report; default off
  --source-revision <rev>   declared revision the coverage report was produced against
  --mutation-report <path>  external Stryker mutation report to attach
  --mutation-source-revision <rev>  declared revision the mutation report was produced against (valid git rev or unknown)
  --jest-report <path>      external Jest --json report to attach (advisory per-declaration flaky signal)
  --jest-source-revision <rev>  declared revision the Jest report was produced against (valid git rev or unknown; advisory only)
  --provenance <path>       write a provenance manifest JSON sidecar to <path> (single path, not repeatable)
  --no-log                  do not write .checktest/ run logs or update .gitignore (default: logging on)
  --log-max <bytes>         cap one run log file; an oversized report is logged as a small stub (default: no cap)
  --log-retention <N>       keep at most N run logs, pruning the oldest after a write (default: unlimited)
  --config <path>           explicit config file (checktest.config.json); no implicit discovery

Writes the report (JSON by default, SARIF 2.1.0 with --format sarif) to
stdout. Exits 0 when the rule was evaluated (any
rule result, including FAIL, and any UNSUPPORTED analysis), 2 when the engine
reached no verdict (including a file that declares no tests), and 1 on a usage
error or a failed run.

Usage: checktest doctor [--json] [--test <path>] [--adapter <id>] [--config <path>]

  --json          emit machine-readable JSON (kind: doctor)
  --test <path>   probe adapter dispatch for <path> (prints adapterId/decidedBy/reason)
  --adapter <id>  explicit adapter id for the dispatch probe (unregistered ids fall through)
  --config <path> validate an explicit config file (read-only)

Exits 0 on diagnostic success, 2 when dispatch is unresolvable, 1 on usage error.

Usage: checktest explain --rule <id> [--json]

  --rule <id>   registered rule id to explain (required)
  --json        emit machine-readable JSON (kind: explain)

Prints the rule meaning, applicability, required evidence, evaluation,
severity, status, rationale, limitations and docsUrl from RuleMetadata.
Exits 0 on success; 1 on a missing or unregistered --rule (usage error).

Usage: checktest plan --test <path> [--type <TYPE>] [--adapter <id>] [--json]

  --test <path>   probe which registered ACTIVE rules <path> can satisfy (read-only; no report written)
  --type <TYPE>   declared test type (default UNKNOWN; never inferred from the file)
  --adapter <id>  explicit adapter id for the dispatch probe (unregistered ids fall through)
  --json          emit machine-readable JSON (kind: plan; JSON is the only format)

Prints the adapter dispatch, a per-rule readiness classification
(source-satisfiable, or missing-external-evidence with the flags each rule
needs), the source-satisfiable rule ids and one advisory suggested check
command. Runs no evaluations. Exits 0 on success (including zero ACTIVE
rules), 2 when dispatch is unresolvable (JSON payload still written), 1 on
usage error.

Usage: checktest mutation-sandbox init [--dir <path>] [--json]

  init           create a gitignored sandbox dir + prepped Stryker config
  --dir <path>   target repository root (default: current working directory)
  --json         emit machine-readable JSON (kind: mutation-sandbox)

Prepares a safe working area for external Stryker mutation testing. CheckTest
never runs Stryker. Exits 0 on success, 1 on usage error.
```

### Flags

| Flag                               | Description                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--test <path>`                    | Path to the test file to analyze (required)                                                                                                                                                                                                                                                                                                              |
| `--type <TYPE>`                    | Declared test type: `UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`, `UNKNOWN` (default `UNKNOWN`)                                                                                                                                                                                                                                                 |
| `--adapter <id>`                   | Adapter to dispatch with (default: resolved via flag > manifest > extension, ADR-034)                                                                                                                                                                                                                                                                    |
| `--framework <name>`               | Declared framework for the analyzed file, beats detection; unknown values fail closed as UNSUPPORTED                                                                                                                                                                                                                                                     |
| `--rule <id>`                      | Rule ID to evaluate; repeat the flag to evaluate several rules in one run (deduped, first-occurrence order; default `CT-INT-001`)                                                                                                                                                                                                                        |
| `--all-rules`                      | Evaluate every ACTIVE registered rule in one run (DRAFT rules stay excluded unless also named via `--rule`; sugar for repeating `--rule`)                                                                                                                                                                                                                |
| `--format <fmt>`                   | Report format: `json` or `sarif` (default `json`)                                                                                                                                                                                                                                                                                                        |
| `--coverage-report <path>`         | External Istanbul/c8 coverage report JSON to attach                                                                                                                                                                                                                                                                                                      |
| `--coverage-map <from>=<to>`       | Map analyzed file path to report key (repeatable; expects `<from>=<to>`)                                                                                                                                                                                                                                                                                 |
| `--per-test-run`                   | Mark the coverage report as a single-test-file run (CT-COV-001)                                                                                                                                                                                                                                                                                          |
| `--per-declaration-coverage`       | Attribute per-declaration `line_coverage` evidence per declaration (opt-in, default off; requires `--coverage-report`; Tier 1 numeric under `--per-test-run` + declared `--source-revision` + KNOWN+COMPLETE mapped target + single declaration; Tier 2/3 availability UNKNOWN ⇒ no value; run-scoped file-level evidence, not per-test causality proof) |
| `--source-revision <rev>`          | Declared revision the coverage report was produced against (CLI beats config `sourceRevision`)                                                                                                                                                                                                                                                           |
| `--mutation-report <path>`         | External Stryker mutation report JSON to attach                                                                                                                                                                                                                                                                                                          |
| `--mutation-source-revision <rev>` | Declared revision the mutation report was produced against (valid git rev or `unknown`)                                                                                                                                                                                                                                                                  |
| `--jest-report <path>`             | External Jest `--json` report to attach (advisory per-declaration flaky signal; jest 29.7.0 shape only, ADR-049)                                                                                                                                                                                                                                         |
| `--jest-source-revision <rev>`     | Declared revision the Jest report was produced against (valid git rev or `unknown`; advisory only)                                                                                                                                                                                                                                                       |
| `--provenance <path>`              | Write a provenance manifest JSON sidecar to `<path>` (single path, not repeatable)                                                                                                                                                                                                                                                                       |
| `--no-log`                         | Opt out of run logging for this invocation: no `.checktest/runs/*.json` write, no `.checktest/index.jsonl` append, no `.gitignore` append. Logging is on by default; independent of `--provenance`.                                                                                                                                                      |
| `--log-max <bytes>`                | Cap one run log file's size (positive integer). A report larger than the cap is logged as a small `{ logTruncated: true, maxBytes, sizeBytes }` JSON stub instead of the full body, so every `runs/*.json` stays parseable; stdout and the index line are unchanged. Default: no cap.                                                                    |
| `--log-retention <N>`              | Keep at most `N` run logs (positive integer). After a successful write the oldest `index.jsonl` lines and the run files they point at are deleted (`index.jsonl` line order is write order). Default: unlimited (no pruning).                                                                                                                            |
| `--config <path>`                  | Explicit config file (`checktest.config.json`); no implicit discovery                                                                                                                                                                                                                                                                                    |

### Config File

Config is explicit-only: pass `--config <path>`; there is no implicit discovery of `checktest.config.json`.

Top-level keys are `rules` and `sourceRevision` (`src/core/config.ts:23-28`); `sourceRevision` must be a string and unknown top-level keys are rejected (`src/core/config.ts:65-72`). Each rule entry is an override shaped `{ enabled?, thresholds?: { passAtLeast?, failAtMost? }, severity?: 'error'|'warning'|'info' }` (`src/core/config.ts:12-21`).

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

- Precedence: CLI `--source-revision` beats config `sourceRevision` (see the Flags table above).
- Thresholds are not configurable for every rule: CT-COV-001 has `thresholds_inert: true` (`src/rules/ct-cov-001.ts:28`) and a `thresholds` override is rejected with `invalid --config: thresholds are not configurable for rule '<id>': its thresholds are inert` (`src/core/config.ts:117`).
- Local-decision rules reject thresholds with a distinct message: `invalid --config: 'thresholds' is not configurable for local-decision rule '<id>'` (`src/core/config.ts:113`).

### Mutation Testing

Attach an external Stryker mutation report and evaluate CT-MUT-001 against it.

```sh
npx stryker run --reporters json
checktest check --test <file> --mutation-report <path> --mutation-source-revision <rev>
```

- `--mutation-report <path>` attaches the external Stryker mutation report JSON.
- `--mutation-source-revision <rev>` declares the revision the mutation report was produced against (valid git rev or `unknown`).
- Freshness: report usable when declared revision matches analyzed git HEAD; mismatch or missing flag → INDETERMINATE (CT-MUT-001), never FAIL from stale/missing report.
- CT-MUT-001: PASS ≥ 0.5 / FAIL < 0.5 on mutation_score, only when freshness established. The verdict is file-level (mutation evidence is never per-declaration): it appears as a `ruleResults` entry with no `test_id`, alongside any per-test findings, and its `rationale` states that no per-declaration attribution is claimed.

### Mutation sandbox

`checktest mutation-sandbox init [--dir <repo-root>]` prepares a safe working area for external Stryker mutation testing: it creates a gitignored `.checktest-sandbox/` directory and writes a Stryker config bound to it (`tempDirName` inside the sandbox, `inPlace: false`). Run Stryker there, then attach the produced report with `--mutation-report`.

```sh
checktest mutation-sandbox init
npx stryker run .checktest-sandbox/stryker.config.json
checktest check --test <file> --mutation-report reports/mutation/mutation.json --mutation-source-revision <rev>
```

CheckTest never runs Stryker; the helper only prepares the sandbox and prints the required `.gitignore` line. For a foreign repository the foreign `.gitignore` is never modified silently — add the printed `.checktest-sandbox/` line yourself. No enforcement is claimed. See [docs/limitations.md](./docs/limitations.md) §37.

The config goes as a positional argument: stryker 10.1.1 rejects `--configFile` (`error: unknown option '--configFile'`), and the json report lands at Stryker's default `reports/mutation/mutation.json`.

#### Opt-in run recipe (no schedule)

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
- `--coverage-map <test>=<source>` maps the analyzed test file to the mutated source file so the file-level `mutation_score` record resolves (`applyMutationReport` in `src/providers/mutation.ts`); unmapped ⇒ UNKNOWN `no mutation data for <file>` ⇒ CT-MUT-001 INDETERMINATE.
- `--mutation-source-revision` must be the FULL `git rev-parse HEAD` (40-hex), never an abbreviated SHA: the provider string-compares it against the analyzed revision (also full `git rev-parse HEAD`, `detectAnalyzedRevision` in `src/cli.ts`), and a short SHA passes flag validation (`isValidGitRevision` in `src/cli.ts`) but mismatches ⇒ `mutation_score` UNKNOWN with no value ⇒ CT-MUT-001 INDETERMINATE — never zero, never FAIL from a stale report.
- The report is read-only EXTERNAL evidence; a report with a mismatched or missing revision stays UNKNOWN/INDETERMINATE (never a zero score). Full contract: [docs/limitations.md](./docs/limitations.md) §41.

### Run logs

Every `check` run that produces a report (the verdict path, exit 0 or 2, and the no-adapter exit-2 envelope) is logged by default: the full report JSON is written byte-for-byte to `.checktest/runs/<UTC-compact>-<pid>-<rand6>.json` and one pointer line is appended to `.checktest/index.jsonl` (`{ logSchemaVersion: 1, ts, test, rules, exitCode, analysisStatus, evaluationStatus, completeness, adapter, reasonCode?, summary, reportPath }` — `reasonCode` only on the no-adapter path). On the first logged run, `.checktest/` is appended to the repo-root `.gitignore` (idempotently, with the `# CheckTest run logs (per-run, gitignored)` marker comment), so the log directory stays out of versioned history. Usage-error and crash exits (exit 1) never log — no report exists on those paths.

Logging is on by default. `--no-log` opts out of both the run write and the `.gitignore` append for that invocation; it does not affect `--provenance`, which stays independent — an explicit `--provenance <path>` sidecar is still written even with `--no-log`. The log root is the invocation directory; set `CHECKTEST_LOG_DIR` to an absolute path to log elsewhere (tests, CI, read-only file systems).

Log writes are best-effort: a write or prune failure emits a `checktest: warning: ...` line on stderr and leaves the run's exit code, verdict, stdout and report schema unchanged. Retention is unlimited by default; opt in to bounding the directory with `--log-retention <N>` (keep the newest N runs) or bound one file with `--log-max <bytes>` (oversized reports log a truncation stub). Both flags are opt-in — an invocation without them writes byte-identical logs. See [docs/limitations.md](./docs/limitations.md) §46.

Inspect the effective log dir with `checktest doctor --json` (env mode): its `logDir` object reports `path`, `exists`, `runCount` (the number of `index.jsonl` lines) and `lastRunAt`, resolved against `CHECKTEST_LOG_DIR` when set.

### Coverage

Supported: Istanbul JSON, c8 JSON, per-test-run derived shape, and raw vitest `coverage-final.json` (flat Istanbul map, shape A) — parsed natively; malformed shape-A entries fail closed to `UNKNOWN`, never a zero-coverage `KNOWN`. See [docs/limitations.md](./docs/limitations.md) §25 for accepted shapes, freshness, and file-identity matching, and [supported syntax](./docs/supported-syntax.md#coverage-formats) for adapter-specific matching rules.

Per-declaration coverage: the opt-in `--per-declaration-coverage` flag (default off; requires `--coverage-report`) attributes `line_coverage` evidence per declaration behind a tiered model ([Limitations §43](./docs/limitations.md#43-per-declaration-coverage-attribution-behind-a-flag)). Tier 1 yields a numeric KNOWN covered-line count only when every precondition holds: `--per-test-run` attestation, a declared `--source-revision` equal to the analyzed revision, a KNOWN+COMPLETE mapped target, self-coverage, and exactly one declaration in the analyzed file. Tier 2/3 report availability UNKNOWN with no numeric value (missing is not zero). Coverage evidence is run-scoped file-level linkage reported per declaration — it is not per-test execution causality proof.

### Jest advisory flaky signal

Attach an external Jest `--json` report — produced by your own Jest run (jest is NOT a CheckTest dependency) — with `--jest-report <path>` and declare its revision with `--jest-source-revision <rev>`. The provider (`applyJestReport` in `src/providers/jest.ts`) attaches an OPTIONAL, present-only advisory `flaky_signal` record to the per-declaration evidence (`testResults[].evidence`) ([ADR-049](./docs/adr/ADR-049-advisory-flaky-signal-jest-ingestion.md)):

- **Advisory only.** The record never gates a rule verdict, never changes `evaluationStatus`, and never changes an exit code. It is a hint, not a finding.
- **Derivation is an inference, not a measurement.** A within-report disagreement is derived stop-on-pass style: a test with `status: 'passed'` and `invocations > 1` implies an earlier invocation failed (jest-circus only re-runs while failing). `retryReasons[]` is enrichment-only and is not read.
- **Supported shape: jest 29.7.0 `--json` only.** Unknown-shape or other-major (e.g. jest 30+) reports are validated before derivation and degrade to `INDETERMINATE` — never a crash, never a fabricated signal, never a zero.
- **Freshness.** A `--jest-source-revision` that mismatches the analyzed revision (or is `unknown`) yields `UNKNOWN` — no stale signal — mirroring the coverage provider's revision gate. Cross-revision joins are not supported.
- **Identity is a title join, never guessed.** Duplicate titles, multiple assertion rows sharing the (file, title) key, and `it.each` row titles all yield `INDETERMINATE`. Declaration line IDs drift on source edits: do not persist or join `flaky_signal` records across revisions by line id.
- **Degrade-safe.** A missing, unreadable, or malformed report leaves the envelope untouched. No `--jest-report` means no record and no key (present-only).

### Multi-rule reports

Repeating `--rule` evaluates several rules against one test file in a single run:

```sh
checktest --test file.test.ts --rule CT-INT-001 --rule CT-COV-001
```

Scope: one `--test` file only (single-file scope; multi-file is deferred). JSON output only.

Report shape — the envelope keeps all single-rule keys, plus:

```json
{
  ...
  "ruleResults": [ ...first named rule's findings only... ],
  "summary": { ...first named rule's summary only... },
  "rules": [
    { "rule": "CT-INT-001", "ruleResults": [...], "summary": {...} },
    { "rule": "CT-COV-001", "ruleResults": [...], "summary": {...} }
  ]
}
```

- `rules` is present **only** when more than one rule was named; a single `--rule` (or the default) keeps the legacy byte-identical envelope with no `rules` key.
- The top-level `ruleResults` and `summary` mirror the **first named rule** only — they are **not** an aggregate across rules. Each `rules[]` entry carries one rule's own `ruleResults`/`summary`.
- With `--format sarif`, a multi-rule run reports the **first named rule only** (SARIF carries one rule descriptor per run); the `rules` array is JSON-only.
- **D6 opt-in:** DRAFT rules stay excluded by default; naming a rule id via `--rule` is the opt-in. `--all-rules` evaluates every ACTIVE registered rule (DRAFT rules stay excluded unless also named via `--rule`). There is no `--ruleset`.

### Exit Codes

| Code | Meaning                                                                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `0`  | At least one test scope reached a rule verdict (`PASS`, `FAIL`, `INDETERMINATE`, or `N/A`). `FAIL` also exits 0; exit code is not a verdict. |
| `1`  | Usage error or runtime crash                                                                                                                 |
| `2`  | No verdict — engine reached no conclusion (e.g. file declares no tests, or no adapter matched the file)                                      |

`doctor` uses `0` = diagnostic success, `1` = usage error (unknown flag / id), `2` = unresolvable dispatch (`doctor --test <path>` with no matching adapter). `explain` uses `0` = rule printed and `1` = missing/unregistered `--rule`; it has no exit-2 case.

Exit 2 is the no-verdict bucket, not an error severity. When `check` cannot dispatch an adapter (dispatch throws `UnsupportedDispatchError`), it exits 2 with a diagnostic on stderr. In the default JSON format it also writes a stable no-verdict envelope to stdout (additive, `schemaVersion` 0.6 — no rule verdicts are invented). A file that resolves an adapter but declares no tests also exits 2; its report is the normal FAILED-evaluation envelope with empty verdict lists. Live inventory in this checkout resolves most paths via `package.json` (verify with `doctor --test <path>`):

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

`evaluationStatus: FAILED` here means no verdict was reached (the rule was never evaluated) — never a rule FAIL. With `--format sarif` no envelope is emitted: stdout stays empty and the diagnostic rides stderr, unchanged.

### Discoverability

Read-only subcommands help orient a new user without running an analysis.

**`doctor`** — environment probe (manifests, registered adapters + capabilities, config validity). Add `--json` for machine-readable output; add `--test <path>` to probe adapter dispatch for a single file; add `--adapter <id>` to force the adapter for that probe (an unregistered id falls through to the manifest/extension layers, same as `check`).

```sh
checktest doctor            # human-readable env probe (exits 0)
checktest doctor --json     # machine-readable env probe (kind: doctor, schemaVersion 0.6)
checktest doctor --test ./your.test.ts
checktest doctor --test <path> --adapter <id>   # explicit adapter for the dispatch probe
```

**plan** — read-only probe: classifies which ACTIVE rules a test file can satisfy (source-satisfiable vs missing-external-evidence + the flags each needs), lists the source-satisfiable rule ids and one advisory suggested check command. Runs no evaluations, writes no report; `--json` emits `kind: plan`. Same shape as `doctor`/`explain`.

```sh
checktest plan --test <path> [--json]
```

`plan --json` shape — per-rule entries carry `id`, `applies_to`, `required_evidence`, `readiness`, and `requiredFlags` (one entry per missing external evidence item, e.g. `line_coverage` → `--coverage-report`, `mutation_score` → `--mutation-report`); it adds `satisfiableRuleIds` and, when non-empty, an advisory `suggestedCommand`. `plan --test <path>` without `--json` prints the same classification in human-readable form. Exit 0 on success (including zero ACTIVE rules), 2 when dispatch is unresolvable, 1 on usage error.

`doctor --test <path>` output (verbatim, exit 0):

```
checktest doctor (dispatch)
Test: ./your.test.ts
Adapter: typescript-jest-adapter (manifest) resolved
```

`doctor --json` (env mode) shape — capabilities, never a framework-certainty claim:

```json
{
  "kind": "doctor",
  "schemaVersion": "0.6",
  "mode": "env",
  "node": "v24.18.1",
  "manifests": [{ "name": "package.json", "present": true }],
  "adapters": [
    {
      "id": "typescript-jest-adapter",
      "version": "0.1.0",
      "language": "typescript",
      "extensions": [".ts", ".tsx", ".js", ".jsx"],
      "manifestSignatures": ["package.json"],
      "providerHints": ["istanbul", "c8", "stryker"],
      "capabilities": {
        "frameworks": ["jest", "vitest", "mocha"],
        "assertionForms": ["expect-to-be", "expect-to-equal"]
      }
    }
  ],
  "config": { "supplied": false, "status": "not-supplied" },
  "supported": { "extensions": [".ts", ".tsx", ".js", ".jsx"], "frameworks": ["jest", "vitest", "mocha"] }
}
```

**`explain`** — print a registered rule's full `RuleMetadata` (meaning, applicability, required evidence, evaluation, severity, status, rationale, limitations, docs URL) without analyzing any file. Add `--json` for machine-readable output.

```sh
checktest explain --rule CT-INT-001          # human-readable (exits 0)
checktest explain --rule CT-INT-001 --json   # machine-readable (kind: explain, schemaVersion 0.6)
checktest explain --rule CT-NOPE             # unknown id -> exit 1, lists registered ids on stderr
```

`explain --rule CT-INT-001` output (verbatim, exit 0):

```
checktest explain: CT-INT-001
Name: assertion-required
Category: integrity
Description: A test should contain at least one executable verification of an observable outcome.
Applies to: UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E
Required evidence: assertion_count
Analysis scope: test-body
Minimum evidence completeness: COMPLETE
Unknown evidence policy: INDETERMINATE
Conflicting evidence policy: INDETERMINATE
Evaluation:
  Metric: assertion_count
  Pass at least: 1
  Fail at most: 0
Severity: error
Status: active
Rationale: A test without an executable assertion verifies nothing, so its verdict would rest on the absence of evidence.
Limitations: Executability after return/throw and inside callbacks is unresolved (plan A7); unestablished assertion constructs are excluded from the count, so a helper-built assertion is not established.
Docs URL: https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#assertion-forms-11-forms-a9
```

### Rule Lifecycle

- `CT-INT-001` — **Active**
- `CT-INT-003` — **Active**
- `CT-INT-004` — **Active**
- `CT-INT-005` — **Active**
- `CT-COV-001` — **Active**
- `CT-MUT-001` — **Active**
- `CT-FRESH-001` — **Active** (never FAILs; file-level-only evidence — [rule catalog](./docs/rules/catalog.md))

- **Active** — evaluated by default; verdicts produced like any rule.
- **Draft** — excluded by default; opt in via `--rule <id>`.
- **Deprecated** — still evaluated and reported until removal; reports carry `deprecatedSince`.

No Draft or Deprecated rules are registered today; all seven registered rules are Active. `src/rules/ct-demo-001.ts` is an unregistered N/A-path stub used only in tests; it is not a shipped rule (see [rule catalog](./docs/rules/catalog.md)).

### Rule applicability — declared type, category-derived

`--type` is caller-declared and never inferred from a file (default `UNKNOWN`; `UNKNOWN` yields `INDETERMINATE`, never `N/A` — `src/core/evaluation.ts:337-344`). Each rule declares `applies_to` on its `RuleMetadata`; `registerRule` rejects any declared/derived mismatch after `validateRule()` (`src/rules/registry.ts:176-201`), so a registered rule never ships outside its category's allowed set:

| Category  | Allowed concrete types                      |
| --------- | ------------------------------------------- |
| integrity | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| coverage  | UNIT, COMPONENT, INTEGRATION, CONTRACT, E2E |
| mutation  | UNIT, COMPONENT                             |

Integrity and coverage rules declare all five concrete types; CT-MUT-001 declares `UNIT` + `COMPONENT` only (`src/rules/ct-mut-001.ts:37`), so CT-MUT-001 evaluates N/A on INTEGRATION/CONTRACT/E2E runs. CT-DEMO-001 stays the unregistered UNIT-only N/A witness, never a shipped rule.

### Running all seven rules on one file

`--rule` is repeatable: `checktest --test path/to/file.test.ts --rule CT-INT-001 --rule CT-COV-001` evaluates both named rules in one run, deduplicated, in first-occurrence order. There is also an `--all-rules` flag that evaluates every ACTIVE registered rule (DRAFT rules stay excluded unless also named via `--rule`). There is no `--ruleset`. To run the full seven-rule battery against one test file, repeat `--rule` once per id, or loop over the ids:

```sh
for rule in CT-INT-001 CT-INT-003 CT-INT-004 CT-INT-005 CT-COV-001 CT-MUT-001 CT-FRESH-001; do
  echo "== $rule =="
  checktest --test path/to/file.test.ts --rule "$rule" \
    --coverage-report coverage.json \
    --coverage-map "path/to/file.test.ts=path/to/src/file.ts"
done
```

Separate invocations each emit their own single-rule report with its own summary; verdicts are not aggregated across rules. One invocation with several `--rule` flags emits one report whose top-level `ruleResults`/`summary` mirror the **first named rule** only (not an aggregate) and gains an additive `rules` array — one `{ rule, ruleResults, summary }` entry per named rule — present only when more than one rule was named. See [Multi-rule reports](#multi-rule-reports).

## Supported Frameworks

Jest, Vitest and Bun are supported natively. Mocha-class bare-global derivations and Supertest HTTP assertion chains also produce evidence. JSX in `.js` test files parses.

- **Jest**: import from `jest` or any `@jest/*` subpath that ships runtime code
- **Vitest**: import from `vitest` or `vitest/*`; bare `vi.<name>(...)` calls also count as a Vitest signal
- **Bun**: import from `bun:test` → framework `bun`, `derived: false` (`detectFrameworkDetail()` in `src/adapters/typescript/support.ts`); never re-labeled as Jest or Vitest.
- **Derived fallback**: bare `it`/`test` + `expect` (no import) → inferred as Jest; bare `describe`/`it`/`test` without `expect` → `mocha` ([limitations §22](./docs/limitations.md#22-mocha-class-bare-global-derivation))
- **Supertest chains**: `request(app).<method>(...).expect(...)` → `supertest-expect-status` / `supertest-expect-body` ([supported-syntax](./docs/supported-syntax.md#supertest-http-assertion-chains))
- **JSX in `.js`**: files with JSX tags parse via `ts.ScriptKind.JSX` with TS fallback on diagnostics

- **Framework-unknown (`analysisStatus: UNSUPPORTED`, reason `framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]`)**: the framework boundary was reversed (`bun` added to `SUPPORTED_FRAMEWORKS`; `bun:test` imports resolve to framework `bun` via `detectFrameworkDetail()` in `src/adapters/typescript/support.ts`). Action: run the file under a supported runner manifest/import (jest, vitest, mocha, bun); other frameworks are reported UNSUPPORTED and are not auto-detected or adapted. See [limitations §42](./docs/limitations.md).

- **Python**: `pytest` and `unittest`, statically collected (the file is never executed) → adapter id `python-pytest-adapter` ([supported-syntax Python section](./docs/supported-syntax.md#python); [limitations §23](./docs/limitations.md)). The native `tree-sitter` + `tree-sitter-python` parser is declared under `optionalDependencies` in package.json and may be skipped at install; when absent the adapter falls back to the `python3` stdlib-ast earned fallback ([limitations §23](./docs/limitations.md)). Example: `checktest check --test test_sample.py --adapter python-pytest-adapter`
- **Python pytest depth (v1.21.0)**: literal `@pytest.mark.parametrize` lists expand additively to `parametrize_case_count` / `parametrize_cases` on the declaration's `assertion_count` record (identity unchanged; stacked literal decorators multiply). Same-file custom assertion helpers are counted `+1` and classified (`custom assertion helper call`); an unknown simple-name call emits an `unresolved call` signal instead of a fabricated assertion. See [supported-syntax Python depth](./docs/supported-syntax.md#parametrization-helper-detection--unresolved-calls) and [limitations §44/§45](./docs/limitations.md).

See [supported syntax](./docs/supported-syntax.md) for assertion forms and [framework detection](./docs/supported-syntax.md#framework-detection) rules. See [docs/limitations.md](./docs/limitations.md) for declared gaps. Coverage rule CT-COV-001 is Active; with an explicit `--coverage-map` it evaluates mapped coverage — see [docs/limitations.md](./docs/limitations.md) §14.

## Agent Skill (using-checktest)

The repo ships the `using-checktest` skill — the operating guide for using CheckTest _with_ an AI coding agent (verdict semantics, exit-code honesty, evidence-interpretation rules, common mistakes).

- In-repo path: [`.agents/skills/using-checktest/SKILL.md`](./.agents/skills/using-checktest/SKILL.md).
- npm installs: the skill file ships in the published `checktest-cli` package (`package.json` `files` includes `.agents/skills`) — find it at `node_modules/checktest-cli/.agents/skills/using-checktest/SKILL.md`.
- Clone-and-build: copy the repo path into your agent's skills directory, e.g. `mkdir -p ~/.agents/skills && cp -r .agents/skills/using-checktest ~/.agents/skills/` (OpenCode: `~/.config/opencode/skills/`; adjust for your agent's convention).

## Example Output

```json
{
  "test": {
    "id": "tests/example.test.ts",
    "name": "example.test.ts",
    "file": "tests/example.test.ts",
    "language": "typescript",
    "framework": "jest",
    "type": "UNIT"
  },
  "analysisStatus": "SUCCESS",
  "evaluationStatus": "EVALUATED",
  "completeness": "COMPLETE",
  "scope": "test-body",
  "test_type": {
    "value": "UNIT",
    "source": "EXPLICIT"
  },
  "capabilities": {
    "assertion_forms": "AVAILABLE",
    "custom_helper_resolution": "UNAVAILABLE",
    "runtime_execution": "UNAVAILABLE"
  },
  "evidence": {
    "assertion_count": {
      "value": 1,
      "availability": "KNOWN",
      "provenance": "DIRECT",
      "source": "typescript-jest-adapter",
      "collector_version": "0.1.0",
      "scope": "test-body",
      "coverage": {
        "status": "COMPLETE",
        "supported_frameworks": ["jest", "vitest"],
        "supported_assertion_forms": [
          "expect-to-be",
          "expect-to-equal",
          "expect-to-be-truthy",
          "expect-to-be-falsy",
          "expect-to-throw",
          "expect-rejects-to-throw",
          "expect-to-match-snapshot",
          "expect-to-contain",
          "expect-matcher-utils",
          "expect-to-match-object",
          "expect-to-have-been-called-times"
        ]
      },
      "location": {
        "file": "tests/example.test.ts",
        "line": 9
      }
    }
  },
  "ruleResults": [
    {
      "rule_id": "CT-INT-001",
      "result": "PASS",
      "reason": "CT-INT-001: assertion_count=1 >= 1",
      "evidence": ["assertion_count"],
      "test_id": "tests/example.test.ts#it@8",
      "location": {
        "file": "tests/example.test.ts",
        "line": 9
      }
    }
  ],
  "schemaVersion": "0.6",
  "adapter": "typescript-jest-adapter",
  "decidedBy": "manifest",
  "testResults": [
    {
      "test": {
        "id": "tests/example.test.ts#it@8",
        "name": "adds two numbers",
        "line": 8,
        "declaration": "it"
      },
      "analysisStatus": "SUCCESS",
      "evaluationStatus": "EVALUATED",
      "completeness": "COMPLETE",
      "evidence": {
        "assertion_count": {
          "value": 1,
          "availability": "KNOWN",
          "provenance": "DIRECT",
          "source": "typescript-jest-adapter",
          "collector_version": "0.1.0",
          "scope": "test-body",
          "coverage": {
            "status": "COMPLETE",
            "supported_frameworks": ["jest", "vitest"],
            "supported_assertion_forms": [
              "expect-to-be",
              "expect-to-equal",
              "expect-to-be-truthy",
              "expect-to-be-falsy",
              "expect-to-throw",
              "expect-rejects-to-throw",
              "expect-to-match-snapshot",
              "expect-to-contain",
              "expect-matcher-utils",
              "expect-to-match-object",
              "expect-to-have-been-called-times"
            ]
          },
          "location": {
            "file": "tests/example.test.ts",
            "line": 9
          }
        }
      },
      "ruleResults": [
        {
          "rule_id": "CT-INT-001",
          "result": "PASS",
          "reason": "CT-INT-001: assertion_count=1 >= 1",
          "evidence": ["assertion_count"],
          "test_id": "tests/example.test.ts#it@8",
          "location": {
            "file": "tests/example.test.ts",
            "line": 9
          }
        }
      ]
    }
  ],
  "summary": {
    "total": 1,
    "pass": 1,
    "fail": 0,
    "indeterminate": 0,
    "not_applicable": 0,
    "failed": 0
  }
}
```

**schemaVersion 0.6.** The report envelope optionally carries `adapter` and `decidedBy` keys between `schemaVersion` and `testResults`; `decidedBy` records the dispatch layer (`flag`/`manifest`/`extension`/`unsupported`, ADR-034). The example block above already shows `0.6` + `adapter` + `decidedBy`.

### Richer example: evidence strength and unestablished assertions

The example above shows a single straight-line assertion. The report below is a real run over a file with two declarations — one straight-line assertion and one assertion nested inside a callback — and shows `evidenceStrength` on the evidence record AND on the finding, plus the `unestablished_assertions` signal. Generated with the default JSON format (paths are repo-relative, exactly as the CLI emits them when invoked with a relative `--test` path):

```sh
checktest check --test tests/fixtures/int003-probes/probe-mixed.test.ts --type UNIT
```

- `established scope` (line 1): straight-line `expect(10).toBe(10)` — executing the test proves the assertion ran, so its `assertion_count` evidence record and its `PASS` finding both carry `evidenceStrength: "EXECUTION_ESTABLISHED"`.
- `unestablished scope` (line 5): `expect(20).toBe(20)` inside `[1].forEach(...)` — the assertion form is visible in source, but callback execution cannot be established statically. Its evidence record carries `evidenceStrength: "SYNTAX_OBSERVED"` and `unestablished_assertions: { "count": 1, "reasons": [...] }`, and its finding is `INDETERMINATE` (unestablished evidence never produces `FAIL`).
- The file-level `evidence.assertion_count` aggregate carries the weakest strength (`SYNTAX_OBSERVED`) and `availability: "UNKNOWN"`. Strength and availability are independent axes: a strength value never turns `UNKNOWN` into `KNOWN`. An omitted `evidenceStrength` means no strength value was supplied and MUST NOT be read as `EXECUTION_ESTABLISHED`.

```json
{
  "test": {
    "id": "tests/fixtures/int003-probes/probe-mixed.test.ts",
    "name": "probe-mixed.test.ts",
    "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
    "language": "typescript",
    "framework": "jest",
    "type": "UNIT"
  },
  "analysisStatus": "SUCCESS",
  "evaluationStatus": "EVALUATED",
  "completeness": "COMPLETE",
  "scope": "test-body",
  "test_type": {
    "value": "UNIT",
    "source": "EXPLICIT"
  },
  "capabilities": {
    "assertion_forms": "PARTIAL",
    "custom_helper_resolution": "UNAVAILABLE",
    "runtime_execution": "UNAVAILABLE",
    "framework_detection": "PARTIAL"
  },
  "evidence": {
    "assertion_count": {
      "value": 1,
      "availability": "UNKNOWN",
      "provenance": "DIRECT",
      "source": "typescript-jest-adapter",
      "collector_version": "0.1.0",
      "scope": "test-body",
      "coverage": {
        "status": "PARTIAL",
        "supported_frameworks": ["jest", "vitest", "mocha"],
        "supported_assertion_forms": [
          "expect-to-be",
          "expect-to-equal",
          "expect-to-be-truthy",
          "expect-to-be-falsy",
          "expect-to-throw",
          "expect-rejects-to-throw",
          "expect-to-match-snapshot",
          "expect-to-contain",
          "expect-matcher-utils",
          "expect-to-match-object",
          "expect-to-have-been-called-times"
        ]
      },
      "reason": "framework 'jest' derived from bare-global test declarations and expect() usage with no framework import; bare globals cannot distinguish jest from mocha/chai/jasmine, so assertions are counted only when the matcher matches a supported form | 1 of 2 recognized assertion(s) have unestablished executability: expect(20).toBe(20) — assertion is inside a callback; callback execution cannot be established statically",
      "location": {
        "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
        "line": 2
      },
      "evidenceStrength": "SYNTAX_OBSERVED"
    }
  },
  "ruleResults": [
    {
      "rule_id": "CT-INT-001",
      "result": "PASS",
      "reason": "CT-INT-001: assertion_count=1 >= 1",
      "evidence": ["assertion_count"],
      "ruleStatus": "active",
      "description": "A test should contain at least one executable verification of an observable outcome.",
      "rationale": "A test without an executable assertion verifies nothing, so its verdict would rest on the absence of evidence.",
      "limitations": "Executability after return/throw and inside callbacks is unresolved (plan A7); unestablished assertion constructs are excluded from the count, so a helper-built assertion is not established.",
      "docsUrl": "https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#assertion-forms-11-forms-a9",
      "evidenceStrength": "EXECUTION_ESTABLISHED",
      "provenance": "DIRECT",
      "availability": "KNOWN",
      "test_id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@1:0",
      "completeness": "COMPLETE",
      "location": {
        "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
        "line": 2
      }
    },
    {
      "rule_id": "CT-INT-001",
      "result": "INDETERMINATE",
      "reason": "CT-INT-001: coverage.status PARTIAL for 'assertion_count' is below required COMPLETE (1 of 1 recognized assertion(s) have unestablished executability: expect(20).toBe(20) — assertion is inside a callback; callback execution cannot be established statically)",
      "evidence": ["assertion_count"],
      "ruleStatus": "active",
      "description": "A test should contain at least one executable verification of an observable outcome.",
      "rationale": "A test without an executable assertion verifies nothing, so its verdict would rest on the absence of evidence.",
      "limitations": "Executability after return/throw and inside callbacks is unresolved (plan A7); unestablished assertion constructs are excluded from the count, so a helper-built assertion is not established.",
      "docsUrl": "https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#assertion-forms-11-forms-a9",
      "evidenceStrength": "SYNTAX_OBSERVED",
      "provenance": "DIRECT",
      "availability": "UNKNOWN",
      "test_id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@5:0",
      "completeness": "COMPLETE",
      "location": {
        "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
        "line": 6
      }
    }
  ],
  "schemaVersion": "0.6",
  "adapter": "typescript-jest-adapter",
  "decidedBy": "manifest",
  "testResults": [
    {
      "test": {
        "id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@1:0",
        "name": "established scope",
        "line": 1,
        "declaration": "test"
      },
      "analysisStatus": "SUCCESS",
      "evaluationStatus": "EVALUATED",
      "completeness": "COMPLETE",
      "evidence": {
        "assertion_count": {
          "value": 1,
          "availability": "KNOWN",
          "provenance": "DIRECT",
          "source": "typescript-jest-adapter",
          "collector_version": "0.1.0",
          "scope": "test-body",
          "coverage": {
            "status": "COMPLETE",
            "supported_frameworks": ["jest", "vitest", "mocha"],
            "supported_assertion_forms": [
              "expect-to-be",
              "expect-to-equal",
              "expect-to-be-truthy",
              "expect-to-be-falsy",
              "expect-to-throw",
              "expect-rejects-to-throw",
              "expect-to-match-snapshot",
              "expect-to-contain",
              "expect-matcher-utils",
              "expect-to-match-object",
              "expect-to-have-been-called-times"
            ]
          },
          "location": {
            "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
            "line": 2
          },
          "evidenceStrength": "EXECUTION_ESTABLISHED"
        },
        "unestablished_assertion": {
          "value": 0,
          "availability": "KNOWN",
          "provenance": "DIRECT",
          "source": "typescript-jest-adapter",
          "collector_version": "0.1.0",
          "scope": "test-body",
          "coverage": {
            "status": "COMPLETE",
            "supported_frameworks": ["jest", "vitest", "mocha"],
            "supported_assertion_forms": [
              "expect-to-be",
              "expect-to-equal",
              "expect-to-be-truthy",
              "expect-to-be-falsy",
              "expect-to-throw",
              "expect-rejects-to-throw",
              "expect-to-match-snapshot",
              "expect-to-contain",
              "expect-matcher-utils",
              "expect-to-match-object",
              "expect-to-have-been-called-times"
            ]
          },
          "unestablished_assertions": {
            "count": 0,
            "reasons": []
          },
          "evidenceStrength": "SYNTAX_OBSERVED"
        }
      },
      "ruleResults": [
        {
          "rule_id": "CT-INT-001",
          "result": "PASS",
          "reason": "CT-INT-001: assertion_count=1 >= 1",
          "evidence": ["assertion_count"],
          "ruleStatus": "active",
          "description": "A test should contain at least one executable verification of an observable outcome.",
          "rationale": "A test without an executable assertion verifies nothing, so its verdict would rest on the absence of evidence.",
          "limitations": "Executability after return/throw and inside callbacks is unresolved (plan A7); unestablished assertion constructs are excluded from the count, so a helper-built assertion is not established.",
          "docsUrl": "https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#assertion-forms-11-forms-a9",
          "evidenceStrength": "EXECUTION_ESTABLISHED",
          "provenance": "DIRECT",
          "availability": "KNOWN",
          "test_id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@1:0",
          "completeness": "COMPLETE",
          "location": {
            "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
            "line": 2
          }
        }
      ]
    },
    {
      "test": {
        "id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@5:0",
        "name": "unestablished scope",
        "line": 5,
        "declaration": "test"
      },
      "analysisStatus": "SUCCESS",
      "evaluationStatus": "EVALUATED",
      "completeness": "COMPLETE",
      "evidence": {
        "assertion_count": {
          "value": 0,
          "availability": "UNKNOWN",
          "provenance": "DIRECT",
          "source": "typescript-jest-adapter",
          "collector_version": "0.1.0",
          "scope": "test-body",
          "coverage": {
            "status": "PARTIAL",
            "supported_frameworks": ["jest", "vitest", "mocha"],
            "supported_assertion_forms": [
              "expect-to-be",
              "expect-to-equal",
              "expect-to-be-truthy",
              "expect-to-be-falsy",
              "expect-to-throw",
              "expect-rejects-to-throw",
              "expect-to-match-snapshot",
              "expect-to-contain",
              "expect-matcher-utils",
              "expect-to-match-object",
              "expect-to-have-been-called-times"
            ]
          },
          "reason": "1 of 1 recognized assertion(s) have unestablished executability: expect(20).toBe(20) — assertion is inside a callback; callback execution cannot be established statically",
          "location": {
            "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
            "line": 6
          },
          "unestablished_assertions": {
            "count": 1,
            "reasons": ["assertion is inside a callback; callback execution cannot be established statically"]
          },
          "evidenceStrength": "SYNTAX_OBSERVED"
        },
        "unestablished_assertion": {
          "value": 1,
          "availability": "KNOWN",
          "provenance": "DIRECT",
          "source": "typescript-jest-adapter",
          "collector_version": "0.1.0",
          "scope": "test-body",
          "coverage": {
            "status": "PARTIAL",
            "supported_frameworks": ["jest", "vitest", "mocha"],
            "supported_assertion_forms": [
              "expect-to-be",
              "expect-to-equal",
              "expect-to-be-truthy",
              "expect-to-be-falsy",
              "expect-to-throw",
              "expect-rejects-to-throw",
              "expect-to-match-snapshot",
              "expect-to-contain",
              "expect-matcher-utils",
              "expect-to-match-object",
              "expect-to-have-been-called-times"
            ]
          },
          "unestablished_assertions": {
            "count": 1,
            "reasons": ["assertion is inside a callback; callback execution cannot be established statically"]
          },
          "evidenceStrength": "SYNTAX_OBSERVED"
        }
      },
      "ruleResults": [
        {
          "rule_id": "CT-INT-001",
          "result": "INDETERMINATE",
          "reason": "CT-INT-001: coverage.status PARTIAL for 'assertion_count' is below required COMPLETE (1 of 1 recognized assertion(s) have unestablished executability: expect(20).toBe(20) — assertion is inside a callback; callback execution cannot be established statically)",
          "evidence": ["assertion_count"],
          "ruleStatus": "active",
          "description": "A test should contain at least one executable verification of an observable outcome.",
          "rationale": "A test without an executable assertion verifies nothing, so its verdict would rest on the absence of evidence.",
          "limitations": "Executability after return/throw and inside callbacks is unresolved (plan A7); unestablished assertion constructs are excluded from the count, so a helper-built assertion is not established.",
          "docsUrl": "https://github.com/victor-petropoulos/CheckTest/blob/main/docs/supported-syntax.md#assertion-forms-11-forms-a9",
          "evidenceStrength": "SYNTAX_OBSERVED",
          "provenance": "DIRECT",
          "availability": "UNKNOWN",
          "test_id": "tests/fixtures/int003-probes/probe-mixed.test.ts#test@5:0",
          "completeness": "COMPLETE",
          "location": {
            "file": "tests/fixtures/int003-probes/probe-mixed.test.ts",
            "line": 6
          }
        }
      ]
    }
  ],
  "summary": {
    "total": 2,
    "pass": 1,
    "fail": 0,
    "indeterminate": 1,
    "not_applicable": 0,
    "failed": 0
  }
}
```

## Documentation

| Doc                                                        | Content                                                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| [docs/supported-syntax.md](./docs/supported-syntax.md)     | Assertion forms, declaration types, straight-line body rule                                     |
| [docs/limitations.md](./docs/limitations.md)               | Known gaps and intentional boundaries                                                           |
| [docs/architecture.md](./docs/architecture.md)             | Evaluation lifecycle, adapter/evidence/rule/reporting model                                     |
| [docs/evaluation-model.md](./docs/evaluation-model.md)     | Verdict, evidence and analysis-condition semantics                                              |
| [docs/reporting-contract.md](./docs/reporting-contract.md) | Wire contract: envelope, evidence, findings, testResults, summary, SARIF mapping, compatibility |
| [docs/exit-codes.md](./docs/exit-codes.md)                 | Exit-code matrix per command, with source anchors                                               |
| [docs/rules/catalog.md](./docs/rules/catalog.md)           | Per-rule data, applicability, evidence and limitations                                          |
