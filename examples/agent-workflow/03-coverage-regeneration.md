# Example 3 — coverage evidence regenerated

> **CheckTest supports engineering judgment; it is not a merge gate.** CI policy that consumes its output is a separate owner decision.

Trigger: "Coverage evidence regenerated → Conditional" ([§8.3](../../docs/agent-invocation-triggers.md#83-invocation-trigger-matrix)) — first apply the [§8.4 impact procedure](../../docs/agent-role-matrix.md#84-change-impact-analysis). Reuse the same test fixture; only external evidence changes. Commands come from the verified `node dist/src/cli.js --help` surface; full inventory in the [skill](../../.agents/skills/using-checktest/SKILL.md) + [command reference](../../.agents/skills/using-checktest/references/command-reference.md), never duplicated here.

CheckTest only **reads** a coverage report produced elsewhere. The tiny Istanbul-style report below is written to `/tmp` for the run (not into `fixtures/`: a changed `*.json` near the repo can disturb `checkchange` gates).

## Command A — regenerated report with matching revision (from repo root)

```sh
FULL=$(git rev-parse HEAD)
ABS="$PWD/examples/agent-workflow/fixtures/sample.ts"
printf '{"covered":{"%s":[1,1,1,1,1,1,1,1]}}\n' "$ABS" > /tmp/agent-workflow-coverage.json
node dist/src/cli.js check --test examples/agent-workflow/fixtures/sample.ts --type UNIT --rule CT-COV-001 --coverage-report /tmp/agent-workflow-coverage.json --source-revision "$FULL" --per-test-run --coverage-map "examples/agent-workflow/fixtures/sample.ts=examples/agent-workflow/fixtures/sample.ts"
```

**Actual exit code: `0`**

`--per-test-run` attests the report was produced by a single-test-file run, and `--coverage-map` maps the analyzed test file to the report key so CT-COV-001 evaluates mapped per-declaration coverage.

Real output excerpt (verbatim filtered lines):

```json
      "value": 8,
      "availability": "KNOWN",
      "provenance": "EXTERNAL",
        "status": "COMPLETE",
      "reason": "coverage mapped from examples/agent-workflow/fixtures/sample.ts to examples/agent-workflow/fixtures/sample.ts per user mapping",
      "source_revision": "cdd50e370528cd2fbe75a5c774c0b73592a2d2b1"
      "rule_id": "CT-COV-001",
      "result": "PASS",
      "reason": "CT-COV-001: line_coverage=1 >= 1",
```

## Command B — same report, stale/mismatched revision

```sh
node dist/src/cli.js check --test examples/agent-workflow/fixtures/sample.ts --type UNIT --rule CT-COV-001 --coverage-report /tmp/agent-workflow-coverage.json --source-revision 7f0ffe4 --per-test-run --coverage-map "examples/agent-workflow/fixtures/sample.ts=examples/agent-workflow/fixtures/sample.ts"
```

**Actual exit code: `0`**

Real output excerpt (verbatim filtered lines):

```json
      "value": null,
      "availability": "UNKNOWN",
      "provenance": "EXTERNAL",
        "status": "UNAVAILABLE",
      "reason": "coverage mapped from examples/agent-workflow/fixtures/sample.ts to examples/agent-workflow/fixtures/sample.ts per user mapping (source revision mismatch: report 7f0ffe4 != analyzed cdd50e370528cd2fbe75a5c774c0b73592a2d2b1)",
      "source_revision": "7f0ffe4",
      "rule_id": "CT-COV-001",
      "result": "INDETERMINATE",
      "reason": "CT-COV-001: coverage.status UNAVAILABLE for 'line_coverage' is below required COMPLETE (coverage mapped from examples/agent-workflow/fixtures/sample.ts to examples/agent-workflow/fixtures/sample.ts per user mapping (per-declaration attribution not supported for mapped coverage))",
```

## Interpretation

Matching revision → `PASS`; mismatched revision → `INDETERMINATE`, never a definitive verdict from stale evidence ([reporting contract §4.3](../../docs/reporting-contract.md#43-evidence-records), [skill evidence guidance](../../.agents/skills/using-checktest/SKILL.md)). Both runs exited `0` because a rule verdict was produced in each (`docs/exit-codes.md:16`, [§4.8](../../docs/reporting-contract.md#48-exit-codes)); `INDETERMINATE` must not be treated as PASS ([§8.6](../../docs/agent-workflow.md#86-result-handling)). Freshness metadata (`source_revision`, adapter version, config identity) is checked in [§8.9](../../docs/agent-workflow.md#89-report-freshness).
