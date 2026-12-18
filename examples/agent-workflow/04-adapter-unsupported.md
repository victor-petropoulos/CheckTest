# Example 4 — adapter dispatch and unsupported analysis

> **CheckTest supports engineering judgment; it is not a merge gate.** CI policy that consumes its output is a separate owner decision.

Triggers: "Adapter implementation changed → Yes" calls for conformance/regression ([§8.3](../../docs/agent-invocation-triggers.md#83-invocation-trigger-matrix)). Tester probes dispatch and reports unsupported capabilities; Reviewer checks unsupported/incomplete analysis ([§8.1](../../docs/agent-workflow.md#81-agent-role-model)). Capability inventory is never hardcoded — ask `doctor`; command inventory lives in the [skill](../../.agents/skills/using-checktest/SKILL.md) and [command reference](../../.agents/skills/using-checktest/references/command-reference.md), not here.

## Command A — dispatch probe (from repo root)

```sh
node dist/src/cli.js doctor --test examples/agent-workflow/fixtures/sample.ts
```

**Actual exit code: `0`**

Real output (verbatim, complete):

```text
checktest doctor (dispatch)
Test: examples/agent-workflow/fixtures/sample.ts
Adapter: typescript-jest-adapter (manifest) resolved
```

`manifest` is the `decidedBy` value — adapter resolution is flag > manifest > extension (ADR-034). Do not invent an adapter id.

## Command B — declaration-free input, unresolved framework

Fixture [fixtures/no-tests.ts](./fixtures/no-tests.ts) is deliberately declaration-free: it is valid TypeScript, but contains no `describe` / `it` / `test` declaration.

```sh
node dist/src/cli.js check --test examples/agent-workflow/fixtures/no-tests.ts --type UNIT
```

**Actual exit code: `0`**

Real output excerpt (verbatim filtered lines):

```json
  "analysisStatus": "UNSUPPORTED",
  "evaluationStatus": "EVALUATED",
  "completeness": "NOT_APPLICABLE",
      "reason": "framework 'unknown' is outside the supported framework list [jest, vitest, mocha, bun]; owner_action=declare_supported_framework",
      "rule_id": "CT-INT-001",
      "result": "INDETERMINATE",
      "reason": "CT-INT-001: analysis status UNSUPPORTED (detected framework: unknown) — capabilities not AVAILABLE: assertion_forms, custom_helper_resolution, runtime_execution",
  "adapter": "typescript-jest-adapter",
  "decidedBy": "manifest",
  "testResults": [],
    "pass": 0,
    "fail": 0,
    "indeterminate": 1,
    "not_applicable": 0,
    "failed": 0
```

## Interpretation

`UNSUPPORTED` is an `analysisStatus` value, not a rule verdict; the rule verdict here is `INDETERMINATE` ([reporting contract §4.4](../../docs/reporting-contract.md#44-analysis-status-evaluation-status-and-components), §4.5). Per [§8.6](../../docs/agent-workflow.md#86-result-handling): identify the unsupported capability and its impact; do not present INDETERMINATE as PASS. Exit `0` is not "everything supported" — it means a verdict was reached (`docs/exit-codes.md:16`, [§4.8](../../docs/reporting-contract.md#48-exit-codes)).

For contrast, the exit-`2` no-adapter envelope (no verdict produced, no invented rule results) is specified in `docs/exit-codes.md:18` and [reporting contract §4.1](../../docs/reporting-contract.md#41-json-envelope); no command in this example set produced exit `2`, so none is claimed here. Unsupported or incomplete analysis is reported in the final handoff ([§8.10](../../docs/agent-workflow.md#810-final-handoff)) and may need Researcher investigation ([§8.1](../../docs/agent-workflow.md#81-agent-role-model)).
