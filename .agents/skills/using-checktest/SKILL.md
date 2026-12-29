---
name: using-checktest
description: Use CheckTest to collect deterministic, evidence-based findings about automated tests when creating, modifying, refactoring, or reviewing tests, or when investigating test-analysis results. Use it as supporting evidence, never as a substitute for test execution or engineering judgment.
---

<!--
Canonical repo copy (packaged artifact; `.agents/skills` is in package.json `files`):
  <repo>/.agents/skills/using-checktest/
Local environment copies (same content; sync after every edit):
  ~/.config/opencode/skills/using-checktest/
  ~/.agents/skills/using-checktest/
Sync: copy SKILL.md + references/ to both copies, then `cmp` each pair (exit 0).
`.stryker-tmp/sandbox-*/.agents/skills/using-checktest/` copies are gitignored
mutation-sandbox artifacts, not skill copies — never edit them as canonical.
-->

# Using CheckTest

CheckTest evaluates evidence. You remain responsible for engineering judgment.

This file is the authoritative agent entry point. `checktest --help` is ground truth for flags; `docs/product-contract.md` §5 and [docs/evaluation-model.md](../../../docs/evaluation-model.md) are authoritative for outcome semantics. References (load only when needed): [result interpretation](references/result-interpretation.md), [command reference](references/command-reference.md), [troubleshooting](references/troubleshooting.md), [worked examples](references/examples.md).

## Purpose and scope

CheckTest deterministically analyzes measurable characteristics of individual automated tests. It examines one input file (`--test`) statically, without executing it; that file may declare multiple tests, each evaluated against the selected rules. No LLM determines a verdict. Output: structured findings with verdicts, evidence, explanations, and analysis completeness.

It is **not** a universal test-quality score, a test-rewriting tool, a replacement for test execution/coverage/mutation testing/code review, or a merge gate. It does not establish that a test verifies the correct business requirement or that a change should be merged.

## When to invoke CheckTest

- Creating or modifying automated tests (including AI-generated tests), or changing assertions, test structure, fixtures, helpers, mocks, setup/teardown, test data, or test configuration that may affect evaluated tests.
- Refactoring tests, or reviewing a change that includes automated tests.
- Investigating a CheckTest finding, or interpreting CheckTest JSON or SARIF output.
- Reviewing a baseline or test-evidence regression.
- Diagnosing unsupported, incomplete, or indeterminate analysis.
- Modifying CheckTest rules, adapters, evidence models, or reporting — validate CheckTest itself ([troubleshooting](references/troubleshooting.md#8-changing-checktest-itself)).
- Discovering supported adapters, rules, and assertion forms.

## When NOT to invoke CheckTest

- Only changing application code, with no test code, test helper, or test configuration affected.
- Editing documentation unrelated to test behavior.
- Changing formatting or comments only — unless the task specifically asks for a CheckTest verification run.
- Working in a repository or language/framework with no supported analysis path — unless inspecting capability or limitations.

Do not activate merely because the word "test" appears, and do not run CheckTest on every task by default. If relevance is uncertain, inspect the change scope and explain your decision. Full trigger matrix: `docs/agent-invocation-triggers.md` §8.3.

## Allowed and prohibited actions

A finding is an investigative signal, not authorization to modify code. Before changing anything: read the finding and evidence, inspect the test and production code, understand intended behavior, and decide whether a change is justified.

**Allowed:** inspect evidence, source, helpers, and production code; propose changes for review; make the smallest appropriate change when independently justified; rerun the affected tests; rerun CheckTest after a relevant change; report what was found, changed, verified, and left unresolved; record a workflow disposition beside the verdict.

**Prohibited:** modify production code solely to silence a test-smell finding; delete or weaken a test (or assertion/coverage) to obtain PASS; add a meaningless assertion just to clear a finding; suppress a rule without explaining why; change CheckTest configuration to hide a finding without explicit task justification; treat a successful rerun as proof of correctness beyond what the evidence establishes; convert INDETERMINATE, N/A, UNSUPPORTED, or missing results into PASS or FAIL; rewrite an original verdict or fabricate evidence or command results.

## Lifecycle

1. Decide relevance (triggers/exclusions above).
2. Read this skill.
3. Determine scope and supported analysis path ("Selecting scope").
4. Run the documented command ("Minimum safe command sequence").
5. Inspect the complete result: analysis completeness and evidence limitations.
6. Interpret each result without strengthening its meaning.
7. Investigate findings relevant to the task.
8. Change code only when independently justified by source code and evidence.
9. Rerun CheckTest after relevant changes.
10. Report found, changed, verified, and unresolved.

## Selecting scope

- Prefer explicit repository configuration over guessed directory names. `--config <path>` is explicit — CheckTest does no implicit config discovery.
- Do not scan unrelated generated, vendored, dependency, build, or fixture directories unless configuration includes them.
- Do not silently broaden the scan because the first path returned no results.
- Scope is **one input file per `check`** (it may declare multiple tests). There is no repeatable `--test`, per-test selector, or repository-wide mode; multi-file changes get one check per file ([loop pattern](references/command-reference.md#multi-file-loop-one-check-per-file)).
- Read-only probes: `doctor --json` (adapters/capabilities), `doctor --test <path>` (dispatch), `plan --test <file> --json` (rule readiness).
- If scope cannot be determined, report the ambiguity and ask for direction rather than analyzing an arbitrary directory.
- Record the evaluated scope in the report/handoff.

## Minimum safe command sequence

1. Identify the relevant automated test file(s).
2. Check availability: in any repository other than the CheckTest source repository, use the installed `checktest` binary on `PATH` (`command -v checktest`; `checktest --version`). The `npx --yes tsx src/cli/index.ts` form works only inside the CheckTest source repository (where `src/cli/index.ts` exists) — do not run it from a repository that does not contain `src/cli/index.ts`. Examples use `checktest`. `checktest --help` is ground truth; if no launcher works, report that CheckTest is unavailable and do not infer a verdict.
3. Probe when needed (read-only): `doctor --json` (adapters/capabilities), `doctor --test <path>` (dispatch), `explain --rule <id>` (rule meaning, applicability, evidence requirements).
4. Rule scope: use explicit `--type`/rule scope from the task or project contract. Otherwise follow the missing-contract ladder ([command reference](references/command-reference.md#missing-contract-flow-no-explicit-rule-scope)): inspect the file, run `plan --test <file> --json` (pass `--type <TYPE>` once declared; without it `plan` reports `declaredType: UNKNOWN` and its `suggestedCommand` omits `--type`), declare `--type` from the inspected basis (never filename inference), and run `check` once with exactly `satisfiableRuleIds` as `--rule` flags plus the declared `--type`. Escalate only when genuinely underdetermined after inspection (evidence plus options — never a bare stop or guess-run). `plan` is read-only; `suggestedCommand` is advisory. Never guess a run, use a baked default, or habitually use `--all-rules`; older binaries fall back to `doctor --test` + `explain --rule` ([troubleshooting](references/troubleshooting.md#7-older-or-differing-cli-binaries)).
5. Run `checktest check --test <path> [--type <TYPE>] [--rule <id>]...`:
   - `--rule <id>` repeatable (deduped, first-occurrence order); `--all-rules` runs every ACTIVE rule (DRAFT stays opt-in via `--rule`). Omitting `--rule` evaluates only the default rule `CT-INT-001` — rely on that default only when the task's scope is that single rule.
   - `--type` caller-declared (`UNIT`, `COMPONENT`, `INTEGRATION`, `CONTRACT`, `E2E`; default `UNKNOWN`); never infer from a filename. Omitting `--type` evaluates applicability as `UNKNOWN` (frequently `INDETERMINATE`).
   - Run logging is on by default: `check` writes `.checktest/` run logs and adds `.checktest/` to the `.gitignore` in the working directory. Pass `--no-log` to suppress both when the task expects a clean worktree or no log artifacts.
   - External evidence flags (revision must match current state; stale evidence is never current proof; mutation evidence is file-level): `--coverage-report`, `--coverage-map`, `--per-test-run`, `--source-revision`, `--mutation-report`, `--mutation-source-revision`, `--jest-report`, `--jest-source-revision`, `--per-declaration-coverage` (only with `--coverage-report`). Loop-assertion proof (ADR-048) and Jest flaky signal (ADR-049): [command reference §External evidence](references/command-reference.md#external-evidence).
   - `--provenance <path>` writes a sidecar manifest — metadata, not report output.
6. Capture the result: the report goes to **stdout** (JSON default; `--format sarif` = SARIF 2.1.0; **`check` has no `--json` flag**), plus exit code and stderr.
7. Verify completion before interpreting: process ended, intended adapter ran (`adapter`, `decidedBy`), report parses, and `analysisStatus`/`evaluationStatus`/`completeness` were inspected. A failed command, missing report, or partial analysis is not a successful evaluation.
8. Read results and evidence, inspect source at the reported `location`, and decide independently whether a change is warranted.

## Adapter selection

Identify language and framework from the file; ask `checktest doctor --json` for registered adapters/extensions/frameworks/assertion forms (never hardcode an inventory). Pass `--adapter <id>` only to force one; default resolution is flag, then manifest, then extension (ADR-034). Never invent an adapter id, substitute an unrelated adapter for an unsupported construct, or fabricate normalized evidence. Report unsupported language/framework combinations honestly. Python depth signals never change declaration identity (`docs/supported-syntax.md`, `docs/limitations.md` §44–§45).

## Outcome / action table

| Result or condition                                                    | Meaning                                   | Your behavior                                                             |
| ---------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------------------- |
| `PASS`                                                                 | Pass condition supported by evidence      | No action for this rule; do not overgeneralize to suite health.           |
| `FAIL`                                                                 | Failure condition supported by evidence   | Inspect evidence, rule, and source; decide whether a change is warranted. |
| `INDETERMINATE`                                                        | Evidence insufficient or ambiguous        | Do not assume a defect. Name missing evidence; never present as PASS.     |
| `N/A`                                                                  | Rule does not apply in this context       | No remediation for this rule; not proof of quality.                       |
| Analysis incomplete (`completeness: INCOMPLETE`)                       | Some scope or evidence not analyzed       | Report the limitation; do not call the run comprehensive.                 |
| Unsupported capability (`analysisStatus: UNSUPPORTED`)                 | Outside the adapter's verified capability | Report unsupported coverage; do not infer PASS.                           |
| Execution or collection error (`evaluationStatus: FAILED`, no verdict) | Analysis could not complete reliably      | Treat as failed/incomplete; report a failed command verbatim.             |
| No tests discovered (exit `2`)                                         | No recognized test declarations           | Report discovery result; do not imply PASS or FAIL.                       |

`UNSUPPORTED` and `INCOMPLETE` are analysis/completeness states, not rule verdicts. A no-verdict report (`evaluationStatus: FAILED`, empty `ruleResults`, exit `2`) is neither PASS nor FAIL; `FAILED` is never a rule `FAIL`. Exit `0` does not mean PASS (a `FAIL` also exits `0`) — inspect the JSON report. Exit codes: `check` `0` verdict produced, `1` usage error/crash, `2` no verdict; `doctor` `0`/`1`/`2`; `explain` `0`/`1`; `plan` `0`/`1`/`2`. Full matrix and semantics: [result interpretation](references/result-interpretation.md). Worked run per outcome (PASS, FAIL, INDETERMINATE, N/A, incomplete, unsupported, execution error): [worked examples](references/examples.md) (AG-001…AG-012 map).

**Mandatory uncertainty rules:** never convert INDETERMINATE, N/A, UNSUPPORTED, incomplete, missing, or failed results into PASS or FAIL; keep verdict, analysis status, evaluation status, completeness, and workflow disposition distinct; preserve the original verdict.

## Dispositions stay separate from verdicts

Workflow dispositions: `FIXED`, `ACCEPTED`, `NOT_A_DEFECT`, `NEEDS_EVIDENCE`, `DEFERRED`, `NOT_APPLICABLE`. They are workflow records kept beside — never instead of — the original CheckTest verdict (e.g. `FAIL` + `ACCEPTED` + reason; never rewrite as PASS). Authoritative tables: `docs/agent-workflow.md` §9 and `docs/agent-invocation-triggers.md` §8.7–§8.8. Report `schemaVersion` is `0.6` (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`; schema in `schemas/checktest-report.schema.json`; bump ADR-049) and carries no disposition keys.

## When to rerun

Rerun when a relevant test, assertion, structure, helper, fixture, setup/teardown, test data, or required evidence changes; when coverage or mutation evidence is regenerated; when a prior INCOMPLETE cause is fixed; or when the existing report is stale relative to the current test state. Do not rerun for unrelated production-code changes, unchanged evidence, or a still-valid report. When unsure, verify freshness rather than assume. After a fix: run the affected test, then CheckTest; compare and report both.

## Reporting

Report: whether CheckTest was run and why or why not; the evaluation scope; adapter and framework; evidence sources and revisions; verdict counts; `analysisStatus`/`evaluationStatus`/`completeness`; unsupported capabilities and incomplete analysis; key diagnostics; findings needing attention; dispositions; remediation/rerun and its result; where the authoritative report lives. Reuse the report's own fields; do not invent a second reporting schema. Handoff template: [command reference](references/command-reference.md#handoff-template).

## Role boundaries

All roles consume the same engine output; no role runs a separate evaluation engine, and role-specific interpretation never rewrites a verdict. Canonical flow: implementer → tester → evidence → CheckTest → investigation/remediation → rerun → reviewer → orchestrator. Role boundaries and Security Tester limits: `docs/agent-workflow.md` §8.1, `docs/agent-role-matrix.md` §8.2 (do not infer application security from CheckTest). Production-only changes with unchanged tests do not trigger a run by default. Failure modes: [troubleshooting](references/troubleshooting.md).
