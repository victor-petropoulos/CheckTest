#!/usr/bin/env bash
# P4.6 reproducible sample integration runner (docs/integrations/ci.md).
#
# Runs the CI wrapper (examples/ci/run-checktest-ci.sh) end-to-end against the
# real CheckTest repository itself (dogfooding; MIT) across the acceptance
# scenarios: success, policy CLEAR, policy BLOCKED, incomplete (warn + block),
# indeterminate (warn + block — distinct from FAIL), missing/invalid baseline,
# and a local fork simulation (read-only baseline, no run log, no repo writes).
#
# Usage (from any directory):
#   npm run build
#   bash examples/ci-integration/run-scenarios.sh
#
# Prerequisites: Node >= 18, bash, jq, built CLI (bin/checktest.js +
# dist/src/cli.js).
#
# Environment:
#   CHECKTEST_BIN   CLI override (default: <repo>/bin/checktest.js — built CLI)
#   KEEP_OUTPUT=1   keep the temp artifact directory and print its path
#
# Artifacts are written ONLY under a temp directory; nothing is written into
# the repository. Exit code is 0 only when every scenario matches its expected
# exit code, wrapper status, disposition, completeness, and disclosure.

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
WRAPPER="$REPO_ROOT/examples/ci/run-checktest-ci.sh"
REPO_ID="victor-petropoulos/CheckTest"

CHECKTEST_BIN="${CHECKTEST_BIN:-$REPO_ROOT/bin/checktest.js}"
if [ ! -f "$CHECKTEST_BIN" ] || [ ! -f "$REPO_ROOT/dist/src/cli.js" ]; then
  echo "error: built CLI missing ($CHECKTEST_BIN or dist/src/cli.js). Run: npm run build" >&2
  exit 1
fi
if ! command -v jq >/dev/null 2>&1; then
  echo "error: jq is required by the CI wrapper and this runner" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/checktest-ci-integration.XXXXXX")"
if [ "${KEEP_OUTPUT:-0}" = "1" ]; then
  trap 'echo "artifacts kept at: $TMP_ROOT"' EXIT
else
  trap 'rm -rf "$TMP_ROOT"' EXIT
fi

cd "$REPO_ROOT" || exit 1

FAILURES=0
SCENARIOS=0
LAST_OUT=""

envval() {
  local file="$1" key="$2"
  if [ -f "$file" ]; then
    awk -F= -v k="$key" '$1 == k { sub(/^[^=]*=/, ""); print; exit }' "$file"
  fi
}

sha256() {
  node -e 'const c=require("crypto"),f=require("fs");process.stdout.write(c.createHash("sha256").update(f.readFileSync(process.argv[1])).digest("hex"))' "$1"
}

check_eq() {
  local scenario="$1" label="$2" got="$3" want="$4"
  if [ "$got" = "$want" ]; then
    echo "  ok: $label=$got"
  else
    echo "  FAIL [$scenario]: $label got '$got' want '$want'"
    FAILURES=$((FAILURES + 1))
  fi
}

expect_jq() {
  local scenario="$1" label="$2" file="$3" filter="$4"
  if jq -e "$filter" "$file" >/dev/null 2>&1; then
    echo "  ok: $label"
  else
    echo "  FAIL [$scenario]: $label (jq: $filter) on $file"
    FAILURES=$((FAILURES + 1))
  fi
}

expect_grep() {
  local scenario="$1" label="$2" file="$3" pattern="$4"
  if [ -f "$file" ] && grep -Fq "$pattern" "$file"; then
    echo "  ok: $label"
  else
    echo "  FAIL [$scenario]: $label (expected '$pattern' in $file)"
    FAILURES=$((FAILURES + 1))
  fi
}

# run_scenario <name> <test> <config> <baseline|-> <expect_exit> <expect_status>
#              <expect_disposition> <expect_completeness> [expect_disclosure]
run_scenario() {
  local name="$1" test="$2" config="$3" baseline="$4"
  local want_exit="$5" want_status="$6" want_disp="$7" want_completeness="$8"
  local want_disclosure="${9:-}"
  local out="$TMP_ROOT/$name"
  local rc=0
  local display_baseline=""

  SCENARIOS=$((SCENARIOS + 1))
  mkdir -p "$out"
  if [ "$baseline" != "-" ]; then
    display_baseline=" CHECKTEST_BASELINE=$baseline CHECKTEST_REPOSITORY_ID=$REPO_ID"
  fi

  echo ""
  echo "=== scenario: $name ==="
  echo "  CHECKTEST_CONFIG=$config CHECKTEST_TEST=$test CHECKTEST_TYPE=UNIT${display_baseline} bash examples/ci/run-checktest-ci.sh"

  (
    unset CHECKTEST_BASELINE CHECKTEST_REPOSITORY_ID CHECKTEST_SUMMARY_FILE
    if [ "$baseline" != "-" ]; then
      export CHECKTEST_BASELINE="$baseline" CHECKTEST_REPOSITORY_ID="$REPO_ID"
    fi
    export CHECKTEST_BIN="$CHECKTEST_BIN" CHECKTEST_CONFIG="$config" CHECKTEST_TEST="$test" \
      CHECKTEST_TYPE=UNIT CHECKTEST_OUT_DIR="$out"
    bash "$WRAPPER"
  ) >"$out/wrapper.stdout" 2>"$out/wrapper.stderr" || rc=$?

  local got_status got_disp got_comp disclosure
  got_status="$(envval "$out/result.env" status)"
  got_disp="$(envval "$out/result.env" disposition)"
  got_comp="$(envval "$out/result.env" completeness)"
  disclosure="$(grep -m1 -E '^checktest: policy: ' "$out/check.stderr" 2>/dev/null || true)"

  echo "  observed: exit=$rc status=$got_status disposition=$got_disp completeness=$got_comp"
  echo "  policy: ${disclosure:-none}"
  if [ -f "$out/report.json" ] && jq -e '.schemaVersion' "$out/report.json" >/dev/null 2>&1; then
    echo "  report: $(jq -c '{analysisStatus,evaluationStatus,completeness,summary}' "$out/report.json")"
  fi
  if [ -f "$out/baseline-compare.json" ] && jq -e '.counts' "$out/baseline-compare.json" >/dev/null 2>&1; then
    echo "  baseline: $(jq -c '{status,counts}' "$out/baseline-compare.json")"
  fi

  check_eq "$name" exit "$rc" "$want_exit"
  check_eq "$name" status "$got_status" "$want_status"
  check_eq "$name" disposition "$got_disp" "$want_disp"
  check_eq "$name" completeness "$got_comp" "$want_completeness"
  if [ -n "$want_disclosure" ]; then
    if [ "$disclosure" = "$want_disclosure" ]; then
      echo "  ok: disclosure=$disclosure"
    else
      echo "  FAIL [$name]: disclosure got '$disclosure' want '$want_disclosure'"
      FAILURES=$((FAILURES + 1))
    fi
  fi
  LAST_OUT="$out"
}

CFG_DEFAULT="examples/ci/checktest.config.json"
CFG_CLEAR="examples/ci-integration/configs/clear-existing-ignore.config.json"
CFG_BLOCK_EXISTING="examples/ci-integration/configs/block-existing.config.json"
CFG_BLOCK_INCOMPLETE="examples/ci-integration/configs/block-incomplete.config.json"
CFG_BLOCK_INDETERMINATE="examples/ci-integration/configs/block-indeterminate.config.json"
SAMPLE_FAIL="examples/ci/fixtures/sample.ts"
SAMPLE_BASELINE="examples/ci/baseline.json"

# 1. Success: real repository test file, all PASS, no policy condition matched.
run_scenario success tests/toolchain.test.ts "$CFG_DEFAULT" - \
  0 success NONE COMPLETE ""
expect_jq success "report pass=1 fail=0" "$LAST_OUT/report.json" '.summary.pass == 1 and .summary.fail == 0'

# 2. Policy CLEAR: FAIL outcome ignored by policy; report outcome unchanged.
run_scenario policy-clear "$SAMPLE_FAIL" "$CFG_CLEAR" "$SAMPLE_BASELINE" \
  0 policy-clear CLEAR COMPLETE "checktest: policy: CLEAR (existing_failures=ignore:1)"
expect_jq policy-clear "CLEAR does not rewrite the FAIL outcome" "$LAST_OUT/report.json" \
  '.ruleResults[0].result == "FAIL" and .summary.fail == 1'
expect_jq policy-clear "baseline comparable persistent=1" "$LAST_OUT/baseline-compare.json" \
  '.status == "COMPARABLE" and .counts.persistent == 1'

# 3. Blocking failure: configured policy blocks; exit 1; outcome unchanged.
run_scenario policy-blocked "$SAMPLE_FAIL" "$CFG_BLOCK_EXISTING" - \
  1 policy-blocked BLOCKED COMPLETE "checktest: policy: BLOCKED (existing_failures=block:1)"
expect_jq policy-blocked "BLOCKED does not rewrite the FAIL outcome" "$LAST_OUT/report.json" \
  '.ruleResults[0].result == "FAIL" and .summary.fail == 1'

# 4. Incomplete analysis (real repository test file): disclosed under default warn.
run_scenario incomplete-warn tests/integration/goldens.test.ts "$CFG_DEFAULT" - \
  0 policy-warned WARNED INCOMPLETE "checktest: policy: WARNED (indeterminate=warn:2, incomplete_analysis=warn:1)"
expect_jq incomplete-warn "report completeness stays INCOMPLETE" "$LAST_OUT/report.json" \
  '.completeness == "INCOMPLETE"'

# 5. Incomplete analysis cannot silently pass: incomplete_analysis=block -> exit 1.
run_scenario incomplete-block tests/integration/goldens.test.ts "$CFG_BLOCK_INCOMPLETE" - \
  1 policy-blocked BLOCKED INCOMPLETE "checktest: policy: BLOCKED (indeterminate=ignore:2, incomplete_analysis=block:1)"
expect_jq incomplete-block "report completeness stays INCOMPLETE when blocked" "$LAST_OUT/report.json" \
  '.completeness == "INCOMPLETE"'

# 6. INDETERMINATE distinct from FAIL: COMPLETE analysis, fail=0, indeterminate=1.
run_scenario indeterminate-warn tests/scripts/check-doc-links.test.ts "$CFG_DEFAULT" - \
  0 policy-warned WARNED COMPLETE "checktest: policy: WARNED (indeterminate=warn:1)"
expect_jq indeterminate-warn "INDETERMINATE is distinct from FAIL (fail=0, indeterminate=1)" "$LAST_OUT/report.json" \
  '.summary.fail == 0 and .summary.indeterminate == 1'

# 7. INDETERMINATE can block on its own condition (never classified as existing_failures).
run_scenario indeterminate-block tests/scripts/check-doc-links.test.ts "$CFG_BLOCK_INDETERMINATE" - \
  1 policy-blocked BLOCKED COMPLETE "checktest: policy: BLOCKED (indeterminate=block:1)"
expect_jq indeterminate-block "indeterminate block leaves fail=0" "$LAST_OUT/report.json" \
  '.summary.fail == 0 and .summary.indeterminate == 1'

# 8. Missing baseline: explicit baseline-failure (exit 2), not a policy condition.
run_scenario baseline-missing "$SAMPLE_FAIL" "$CFG_DEFAULT" \
  examples/ci-integration/fixtures/does-not-exist-baseline.json \
  2 baseline-failure NONE unavailable ""
expect_grep baseline-missing "missing baseline error is explicit" "$LAST_OUT/baseline-validate.stderr" "baseline not found"

# 9. Invalid baseline (schema-invalid JSON): explicit baseline-failure (exit 2).
run_scenario baseline-invalid "$SAMPLE_FAIL" "$CFG_DEFAULT" \
  examples/ci-integration/fixtures/invalid-baseline.json \
  2 baseline-failure NONE unavailable ""
expect_grep baseline-invalid "invalid baseline rejected by validate" "$LAST_OUT/baseline-validate.stderr" "invalid baseline"

# 10. Local fork simulation: untrusted fork-like clone, read-only baseline, no repo writes.
echo ""
echo "=== scenario: fork-local-readonly-baseline ==="
SCENARIOS=$((SCENARIOS + 1))
FORK="$TMP_ROOT/fork-repo"
FORK_OUT="$TMP_ROOT/fork-out"
git clone --quiet --no-local --depth 1 "$REPO_ROOT" "$FORK"
mkdir -p "$FORK/examples" "$FORK/.github/workflows"
cp -R "$REPO_ROOT/examples/ci" "$FORK/examples/ci"
cp -R "$REPO_ROOT/examples/ci-integration" "$FORK/examples/ci-integration"
cp "$REPO_ROOT/.github/workflows/checktest-ci-example.yml" "$FORK/.github/workflows/checktest-ci-example.yml"
HASH_BEFORE="$(sha256 "$FORK/examples/ci/baseline.json")"
STATUS_BEFORE="$(git -C "$FORK" status --porcelain)"
FORK_RC=0
(
  cd "$FORK" || exit 1
  unset CHECKTEST_SUMMARY_FILE
  export CHECKTEST_BIN="$CHECKTEST_BIN" CHECKTEST_CONFIG=examples/ci/checktest.config.json \
    CHECKTEST_TEST=examples/ci/fixtures/sample.ts CHECKTEST_TYPE=UNIT \
    CHECKTEST_BASELINE=examples/ci/baseline.json CHECKTEST_REPOSITORY_ID="$REPO_ID" \
    CHECKTEST_OUT_DIR="$FORK_OUT"
  bash examples/ci/run-checktest-ci.sh
) >"$TMP_ROOT/fork.stdout" 2>"$TMP_ROOT/fork.stderr" || FORK_RC=$?
HASH_AFTER="$(sha256 "$FORK/examples/ci/baseline.json")"
STATUS_AFTER="$(git -C "$FORK" status --porcelain)"
FORK_STATUS="$(envval "$FORK_OUT/result.env" status)"
FORK_DISP="$(envval "$FORK_OUT/result.env" disposition)"
FORK_COMP="$(envval "$FORK_OUT/result.env" completeness)"
FORK_DISCLOSURE="$(grep -m1 -E '^checktest: policy: ' "$FORK_OUT/check.stderr" 2>/dev/null || true)"

echo "  observed: exit=$FORK_RC status=$FORK_STATUS disposition=$FORK_DISP completeness=$FORK_COMP"
echo "  policy: ${FORK_DISCLOSURE:-none}"
if [ -f "$FORK_OUT/baseline-compare.json" ] && jq -e '.counts' "$FORK_OUT/baseline-compare.json" >/dev/null 2>&1; then
  echo "  baseline: $(jq -c '{status,counts}' "$FORK_OUT/baseline-compare.json")"
fi
check_eq fork-local-readonly-baseline exit "$FORK_RC" "0"
check_eq fork-local-readonly-baseline status "$FORK_STATUS" "policy-warned"
check_eq fork-local-readonly-baseline disposition "$FORK_DISP" "WARNED"
check_eq fork-local-readonly-baseline completeness "$FORK_COMP" "COMPLETE"
check_eq fork-local-readonly-baseline disclosure "$FORK_DISCLOSURE" \
  "checktest: policy: WARNED (existing_failures=warn:1)"
check_eq fork-local-readonly-baseline "baseline sha256 unchanged" "$HASH_AFTER" "$HASH_BEFORE"
if [ "$STATUS_AFTER" = "$STATUS_BEFORE" ]; then
  echo "  ok: fork git status unchanged (no repo writes)"
else
  echo "  FAIL [fork-local-readonly-baseline]: fork git status changed"
  FAILURES=$((FAILURES + 1))
fi
if [ -e "$FORK/.checktest" ]; then
  echo "  FAIL [fork-local-readonly-baseline]: .checktest run-log directory created in fork copy"
  FAILURES=$((FAILURES + 1))
else
  echo "  ok: no .checktest run-log directory created in fork copy"
fi
expect_jq fork-local-readonly-baseline "fork baseline compare persistent=1" "$FORK_OUT/baseline-compare.json" \
  '.status == "COMPARABLE" and .counts.persistent == 1'

echo ""
if [ "$FAILURES" -ne 0 ]; then
  echo "FAIL: $FAILURES check(s) failed across $SCENARIOS scenarios (real repository: $REPO_ROOT)"
  exit 1
fi
echo "PASS: $SCENARIOS scenarios verified end-to-end in real repository $REPO_ROOT (commit $(git rev-parse --short HEAD))"
exit 0
