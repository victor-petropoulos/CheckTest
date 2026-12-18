# Example 2 — modified assertion and rerun

> **CheckTest supports engineering judgment; it is not a merge gate.** CI policy that consumes its output is a separate owner decision.

Triggers: "Assertion removed → Yes" and "Assertion changed → Yes" ([§8.3](../../docs/agent-invocation-triggers.md#83-invocation-trigger-matrix)); rerun required when assertions change or a report is stale ([§8.8](../../docs/agent-invocation-triggers.md#88-rerun-rules)). Roles: Implementer reruns after the change, Reviewer inspects evidence before any disposition ([§8.1](../../docs/agent-workflow.md#81-agent-role-model)). Command surface: live `node dist/src/cli.js --help`; see [skill](../../.agents/skills/using-checktest/SKILL.md) + [command reference](../../.agents/skills/using-checktest/references/command-reference.md) for inventory — not duplicated here.

Fixture: [fixtures/no-assertion.ts](./fixtures/no-assertion.ts) — same declared test shape as example 1 but the assertion was removed; `assertion_count` drops from `1` to `0`.

## Command (from repo root)

```sh
node dist/src/cli.js check --test examples/agent-workflow/fixtures/no-assertion.ts --type UNIT
```

**Actual exit code: `0`**

## Real output excerpt (verbatim filtered lines)

```json
  "analysisStatus": "SUCCESS",
  "evaluationStatus": "EVALUATED",
  "completeness": "COMPLETE",
      "rule_id": "CT-INT-001",
      "result": "FAIL",
      "reason": "CT-INT-001: assertion_count=0 <= 0",
      "completeness": "COMPLETE",
  "adapter": "typescript-jest-adapter",
  "decidedBy": "manifest",
    "pass": 0,
    "fail": 1,
    "indeterminate": 0,
    "not_applicable": 0,
    "failed": 1
```

## Interpretation

`FAIL` is a rule verdict, not a crash ([reporting contract §4.5](../../docs/reporting-contract.md#45-findings-ruleresults)); exit `0` still means the rule was evaluated (`docs/exit-codes.md:16`, [§4.8](../../docs/reporting-contract.md#48-exit-codes)). Also note `summary.failed: 1` — per [reporting contract §4.7](../../docs/reporting-contract.md#47-summary-counters-and-cli-scope), `failed` counts scopes that did not end in a clean PASS (FAIL verdicts plus aborted scopes), and is not itself a verdict.

Per [§8.6](../../docs/agent-workflow.md#86-result-handling): inspect rule, evidence, and test context; decide whether action is warranted. Do not weaken tests merely to clear a FAIL. If the team accepts the finding, record verdict `FAIL` with disposition `ACCEPTED` — the original verdict is preserved ([§8.7](../../docs/agent-invocation-triggers.md#87-workflow-dispositions)). Rerun after any justified change and before treating the new report as current.
