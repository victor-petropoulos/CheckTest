# CI integration example (P4.3)

Thin, provider-neutral CI wrapper plus a sample config/test fixture backing
[docs/integrations/ci.md](../../docs/integrations/ci.md).

- [run-checktest-ci.sh](./run-checktest-ci.sh) — provider-neutral wrapper around the public `checktest` CLI (config validation, explicit scope, machine-readable report, optional read-only baseline comparison, concise summary, artifacts, tool vs analysis failure distinction). Policy evaluation and exit codes stay in the CLI.
- [checktest.config.json](./checktest.config.json) — sample policy config (default non-disruptive policy table).
- [fixtures/sample.ts](./fixtures/sample.ts) — synthetic fixture: one declared test with no assertion (`FAIL` under `CT-INT-001` with `--type UNIT`).
- [baseline.json](./baseline.json) — sample baseline for the fixture (`baseline create`), used when `CHECKTEST_BASELINE` is set.

Provider adapter example (GitHub Actions): [.github/workflows/checktest-ci-example.yml](../../.github/workflows/checktest-ci-example.yml).
It runs on `workflow_dispatch` only in this repository and is NOT a gate.

Reproducible real-repository sample run (P4.6, 10 scenarios: success, CLEAR,
BLOCKED, incomplete, indeterminate, missing/invalid baseline, local fork
simulation): see [examples/ci-integration](../ci-integration/README.md).
Run it with `npm run build && bash examples/ci-integration/run-scenarios.sh`.

Quick start from the repository root (built local CLI; replace
`CHECKTEST_BIN` with the pinned `npx checktest-cli@2.14.2` form in CI):

```sh
npm run build
CHECKTEST_BIN="$PWD/bin/checktest.js" \
CHECKTEST_CONFIG=examples/ci/checktest.config.json \
CHECKTEST_TEST=examples/ci/fixtures/sample.ts \
CHECKTEST_TYPE=UNIT \
bash examples/ci/run-checktest-ci.sh
```

Expected (default policy): the fixture is an `existing_failures` condition
warned by policy — exit `0`, `result.env` `status=policy-warned`, and the
report, doctor, baseline artifacts, and summary written under
`checktest-artifacts/`. Set `"existing_failures": "block"` in the config to
make the same run exit `1` with `status=policy-blocked`.
