# Example 1 — new automated test

> **CheckTest supports engineering judgment; it is not a merge gate.** CI policy that consumes its output is a separate owner decision.

Trigger: "New automated test → Yes" ([§8.3](../../docs/agent-invocation-triggers.md#83-invocation-trigger-matrix)). Roles: Implementer creates the test, Tester runs evaluation, Reviewer reads the report ([§8.5](../../docs/agent-workflow.md#85-recommended-workflow)). Commands come from the live `node dist/src/cli.js --help` surface; full command inventory in the [skill](../../.agents/skills/using-checktest/SKILL.md) and [command reference](../../.agents/skills/using-checktest/references/command-reference.md) — not duplicated here.

Fixture: [fixtures/sample.ts](./fixtures/sample.ts) — one `it` with `expect(subtotal + tax).toBe(110)`. `--type UNIT` is declared explicitly; the CLI never infers test type from the file.

## Command (from repo root)

```sh
node dist/src/cli.js check --test examples/agent-workflow/fixtures/sample.ts --type UNIT
```

**Actual exit code: `0`**

## Real output excerpt (verbatim filtered lines)

```json
  "analysisStatus": "SUCCESS",
  "evaluationStatus": "EVALUATED",
  "completeness": "COMPLETE",
      "rule_id": "CT-INT-001",
      "result": "PASS",
      "reason": "CT-INT-001: assertion_count=1 >= 1",
      "completeness": "COMPLETE",
  "adapter": "typescript-jest-adapter",
  "decidedBy": "manifest",
    "pass": 1,
    "fail": 0,
    "indeterminate": 0,
    "not_applicable": 0,
    "failed": 0
```

## Interpretation

`PASS` is one of four rule verdicts ([reporting contract §4.5](../../docs/reporting-contract.md#45-findings-ruleresults)); `EVALUATED` means the engine reached a verdict ([§4.4](../../docs/reporting-contract.md#44-analysis-status-evaluation-status-and-components)). Exit `0` means at least one scope was evaluated — not "all good", because `FAIL` also exits `0` (`docs/exit-codes.md:16`, [§4.8](../../docs/reporting-contract.md#48-exit-codes)). Per [§8.6](../../docs/agent-workflow.md#86-result-handling): record the evidence; do not claim universal quality or correctness. Verify [freshness](../../docs/agent-workflow.md#89-report-freshness) before citing this report later; a stale report triggers a rerun ([§8.8](../../docs/agent-invocation-triggers.md#88-rerun-rules)).
