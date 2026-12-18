# Agent workflow worked examples

> **CheckTest supports engineering judgment; it is not a merge gate.** CI policy that consumes its output is a separate owner decision. These examples are advisory evidence for the roles in [agent-workflow.md](../../docs/agent-workflow.md), not merge decisions.

Companion docs: [agent-workflow.md §8.5-8.10](../../docs/agent-workflow.md), [agent-role-matrix.md](../../docs/agent-role-matrix.md), [agent-invocation-triggers.md](../../docs/agent-invocation-triggers.md). Command inventory: [using-checktest skill](../../.agents/skills/using-checktest/SKILL.md) + its references — [command reference](../../.agents/skills/using-checktest/references/command-reference.md), [result interpretation](../../.agents/skills/using-checktest/references/result-interpretation.md), [troubleshooting](../../.agents/skills/using-checktest/references/troubleshooting.md), [worked examples](../../.agents/skills/using-checktest/references/examples.md). Verdicts: [reporting contract §4.5](../../docs/reporting-contract.md#45-findings-ruleresults); exit codes: `docs/exit-codes.md:16-18` (verbatim, never restated here).

## Run context

Every command below was run from the repository root at `7f0ffe4f477ce3710115cfad2809cf74d6b84b6f` (short `7f0ffe4`) with `node dist/src/cli.js`, matching the live `node dist/src/cli.js --help` surface. Each output block is a **filtered excerpt**: lines copied verbatim from the real JSON report, trimmed to the key envelope lines. Full reports were written to stdout; stderr was empty in every run shown. Exit codes are the real process exit codes.

Fixture files ship with these examples:

| Fixture                                                | Purpose                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| [fixtures/sample.ts](./fixtures/sample.ts)             | One declared Jest-style test with a passing assertion (`expect(...).toBe(...)`) |
| [fixtures/no-assertion.ts](./fixtures/no-assertion.ts) | Assertion-less declared test — assertion evidence is zero                       |
| [fixtures/no-tests.ts](./fixtures/no-tests.ts)         | Declaration-free input — adapter resolves but framework is `unknown`            |

Fixtures deliberately use `.ts`, not `.test.ts`: `jest.config.js:10-20` does not ignore `examples/`, and Jest's default `testMatch` collects `*.test.ts`, so a `.test.ts` fixture here would add a suite. None of these files is a Jest suite.

## Examples

1. [01-new-test.md](./01-new-test.md) — new test → `check` → `PASS` (§8.3 "New automated test").
2. [02-modified-assertion-rerun.md](./02-modified-assertion-rerun.md) — assertion removed → rerun → `FAIL` (§8.3 "Assertion removed", §8.8).
3. [03-coverage-regeneration.md](./03-coverage-regeneration.md) — regenerated coverage evidence → `--coverage-report` → `PASS` with matching revision, `INDETERMINATE` with mismatched revision (§8.3, §8.9).
4. [04-adapter-unsupported.md](./04-adapter-unsupported.md) — dispatch probe + declaration-free input → `analysisStatus: UNSUPPORTED`, verdict `INDETERMINATE`, exit `0` (§8.1 Reviewer/Tester, §8.6).

Do not read exit `0` as PASS: a `FAIL` and an `UNSUPPORTED` analysis also exited `0` in these runs (`docs/exit-codes.md:16-18`, [reporting contract §4.8](../../docs/reporting-contract.md#48-exit-codes)). No example here demonstrates the exit-`2` no-verdict envelope; its semantics are specified in `docs/exit-codes.md:18` and [reporting contract §4.1](../../docs/reporting-contract.md#41-json-envelope).
