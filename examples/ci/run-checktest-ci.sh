#!/usr/bin/env bash
# Provider-neutral CheckTest CI wrapper (P4.3; docs/integrations/ci.md).
#
# Thin orchestration around the public `checktest` CLI ONLY. Policy evaluation,
# condition classification and the deciding process exit code are owned by the
# CLI (docs/policy-contract.md; ADR-054); this script never recomputes policy.
# Provider-specific steps (annotations, artifact upload) stay in the CI
# provider's workflow file.
#
# Required env:
#   CHECKTEST_CONFIG   explicit checktest.config.json path (validated with `doctor --config`)
#   CHECKTEST_TEST     explicit test file path (single file; CheckTest never infers scope)
#   CHECKTEST_TYPE     declared test type (UNIT | INTEGRATION | ...; never inferred)
# Optional env:
#   CHECKTEST_CLI_VERSION   pinned npm version of checktest-cli (default: 2.14.0)
#   CHECKTEST_BIN           local executable override (sample/offline runs only; CI uses the pin)
#   CHECKTEST_BASELINE      baseline path; when set, runs read-only validate + compare
#   CHECKTEST_REPOSITORY_ID caller-supplied repository id passed to baseline compare
#   CHECKTEST_OUT_DIR       artifact directory (default: checktest-artifacts)
#   CHECKTEST_SUMMARY_FILE  append the concise markdown summary to this file (e.g. $GITHUB_STEP_SUMMARY)
#
# Writes to CHECKTEST_OUT_DIR (always, including failure paths):
#   report.json, doctor.json, baseline-validate.json, baseline-compare.json,
#   check.stderr, result.env, summary.md, version.txt (+ per-step stderr logs)
#
# Exit code: preserves the deciding CLI step's own 0/1/2 code (no fourth code).
# result.env `status` distinguishes policy block, tool failure, analysis
# no-verdict, and baseline failure; report.json/summary.md keep the evidence.

set -u

CHECKTEST_CLI_VERSION="${CHECKTEST_CLI_VERSION:-2.14.0}"
CHECKTEST_CONFIG="${CHECKTEST_CONFIG:-}"
CHECKTEST_TEST="${CHECKTEST_TEST:-}"
CHECKTEST_TYPE="${CHECKTEST_TYPE:-}"
CHECKTEST_BASELINE="${CHECKTEST_BASELINE:-}"
CHECKTEST_REPOSITORY_ID="${CHECKTEST_REPOSITORY_ID:-}"
CHECKTEST_OUT_DIR="${CHECKTEST_OUT_DIR:-checktest-artifacts}"
CHECKTEST_SUMMARY_FILE="${CHECKTEST_SUMMARY_FILE:-}"

run_cli() {
  if [ -n "${CHECKTEST_BIN:-}" ]; then
    "$CHECKTEST_BIN" "$@"
  else
    npx --yes "checktest-cli@${CHECKTEST_CLI_VERSION}" "$@"
  fi
}

mkdir -p "$CHECKTEST_OUT_DIR"

CLI_VERSION="unknown"
ANALYSIS_STATUS="unavailable"
EVALUATION_STATUS="unavailable"
COMPLETENESS="unavailable"
FINDINGS_SUMMARY="unavailable"
POLICY_LINE=""
DISPOSITION="NONE"
BASELINE_SUMMARY="not configured"
CHECK_EXIT=""

# $1 = status, $2 = exit code, $3 = reason
write_summary() {
  local status="$1" code="$2" reason="$3"
  {
    printf 'status=%s\n' "$status"
    printf 'exit_code=%s\n' "$code"
    printf 'disposition=%s\n' "$DISPOSITION"
    printf 'cli_exit=%s\n' "$CHECK_EXIT"
    printf 'cli_version=%s\n' "$CLI_VERSION"
    printf 'analysis_status=%s\n' "$ANALYSIS_STATUS"
    printf 'evaluation_status=%s\n' "$EVALUATION_STATUS"
    printf 'completeness=%s\n' "$COMPLETENESS"
  } > "$CHECKTEST_OUT_DIR/result.env"

  {
    printf '## CheckTest CI summary\n'
    printf '\n'
    printf -- '- Result: **%s** — %s\n' "$status" "$reason"
    printf -- '- Scope: %s (type %s)\n' "$CHECKTEST_TEST" "$CHECKTEST_TYPE"
    printf -- '- CheckTest CLI: %s\n' "$CLI_VERSION"
    printf -- '- Analysis: %s / evaluation %s / completeness %s\n' "$ANALYSIS_STATUS" "$EVALUATION_STATUS" "$COMPLETENESS"
    printf -- '- Findings: %s\n' "$FINDINGS_SUMMARY"
    if [ -n "$POLICY_LINE" ]; then
      printf -- '- Policy (CLI disclosure): %s\n' "$POLICY_LINE"
    else
      printf -- '- Policy (CLI disclosure): none (no policy condition matched, or no policy configured)\n'
    fi
    printf -- '- Baseline: %s\n' "$BASELINE_SUMMARY"
    printf -- '- Artifacts: %s/ (report.json, doctor.json, result.env, summary.md)\n' "$CHECKTEST_OUT_DIR"
  } > "$CHECKTEST_OUT_DIR/summary.md"

  cat "$CHECKTEST_OUT_DIR/summary.md"
  if [ -n "$CHECKTEST_SUMMARY_FILE" ]; then
    cat "$CHECKTEST_OUT_DIR/summary.md" >> "$CHECKTEST_SUMMARY_FILE"
  fi
}

# $1 = status, $2 = exit code, $3 = reason
fail() {
  write_summary "$1" "$2" "$3"
  exit "$2"
}

if ! command -v jq >/dev/null 2>&1; then
  fail "tool-failure" 1 "jq is required by the CI wrapper to read machine-readable CLI output"
fi

if [ -z "$CHECKTEST_CONFIG" ] || [ -z "$CHECKTEST_TEST" ] || [ -z "$CHECKTEST_TYPE" ]; then
  fail "tool-failure" 1 "CHECKTEST_CONFIG, CHECKTEST_TEST and CHECKTEST_TYPE are required (explicit scope; no implicit discovery)"
fi

# 1. Config validation (read-only) through the public CLI.
CONFIG_EXIT=0
run_cli doctor --config "$CHECKTEST_CONFIG" --json > "$CHECKTEST_OUT_DIR/doctor.json" 2> "$CHECKTEST_OUT_DIR/doctor.stderr" || CONFIG_EXIT=$?
if [ "$CONFIG_EXIT" -ne 0 ] || ! jq -e '.config.status == "valid"' "$CHECKTEST_OUT_DIR/doctor.json" >/dev/null 2>&1; then
  fail "tool-failure" 1 "config validation failed (checktest doctor --config exited $CONFIG_EXIT)"
fi

# 2. Record the CLI version actually executed (pinned invocation below).
CLI_VERSION="$(run_cli --version 2>/dev/null || printf 'unknown')"
printf '%s\n' "$CLI_VERSION" > "$CHECKTEST_OUT_DIR/version.txt"

# 3. Baseline comparison when configured: strictly read-only (validate +
# compare). Missing/invalid baseline is an explicit error path, never a policy
# condition and never a silent pass (docs/policy-contract.md §3; baseline
# contract §2.2/§2.4). This wrapper never creates or updates a baseline.
if [ -n "$CHECKTEST_BASELINE" ]; then
  BVALID_EXIT=0
  run_cli baseline validate --baseline "$CHECKTEST_BASELINE" --json > "$CHECKTEST_OUT_DIR/baseline-validate.json" 2> "$CHECKTEST_OUT_DIR/baseline-validate.stderr" || BVALID_EXIT=$?
  if [ "$BVALID_EXIT" -ne 0 ]; then
    fail "baseline-failure" "$BVALID_EXIT" "baseline validate failed for '$CHECKTEST_BASELINE' (exit $BVALID_EXIT); missing/invalid baseline is an error path, not a policy condition"
  fi
  BCMP_EXIT=0
  if [ -n "$CHECKTEST_REPOSITORY_ID" ]; then
    run_cli baseline compare --test "$CHECKTEST_TEST" --type "$CHECKTEST_TYPE" --config "$CHECKTEST_CONFIG" --baseline "$CHECKTEST_BASELINE" --repository-id "$CHECKTEST_REPOSITORY_ID" --json > "$CHECKTEST_OUT_DIR/baseline-compare.json" 2> "$CHECKTEST_OUT_DIR/baseline-compare.stderr" || BCMP_EXIT=$?
  else
    run_cli baseline compare --test "$CHECKTEST_TEST" --type "$CHECKTEST_TYPE" --config "$CHECKTEST_CONFIG" --baseline "$CHECKTEST_BASELINE" --json > "$CHECKTEST_OUT_DIR/baseline-compare.json" 2> "$CHECKTEST_OUT_DIR/baseline-compare.stderr" || BCMP_EXIT=$?
  fi
  if [ "$BCMP_EXIT" -ne 0 ]; then
    fail "tool-failure" "$BCMP_EXIT" "baseline compare failed for '$CHECKTEST_BASELINE' (exit $BCMP_EXIT)"
  fi
fi

# 4. Analysis with policy: the CLI owns classification, disposition and exit.
CHECK_EXIT=0
run_cli check --test "$CHECKTEST_TEST" --type "$CHECKTEST_TYPE" --config "$CHECKTEST_CONFIG" --format json --no-log > "$CHECKTEST_OUT_DIR/report.json" 2> "$CHECKTEST_OUT_DIR/check.stderr" || CHECK_EXIT=$?

REPORT_VALID=0
if jq -e '.schemaVersion' "$CHECKTEST_OUT_DIR/report.json" >/dev/null 2>&1; then
  REPORT_VALID=1
fi

# Read the CLI's own deterministic disclosure line; never recompute policy.
POLICY_LINE="$(grep -m1 -E '^checktest: policy: ' "$CHECKTEST_OUT_DIR/check.stderr" || true)"
case "$POLICY_LINE" in
  'checktest: policy: BLOCKED'*) DISPOSITION='BLOCKED' ;;
  'checktest: policy: WARNED'*) DISPOSITION='WARNED' ;;
  'checktest: policy: CLEAR'*) DISPOSITION='CLEAR' ;;
  *) DISPOSITION='NONE' ;;
esac

if [ "$REPORT_VALID" -eq 1 ]; then
  ANALYSIS_STATUS="$(jq -r '.analysisStatus // "unknown"' "$CHECKTEST_OUT_DIR/report.json")"
  EVALUATION_STATUS="$(jq -r '.evaluationStatus // "unknown"' "$CHECKTEST_OUT_DIR/report.json")"
  COMPLETENESS="$(jq -r '.completeness // "unknown"' "$CHECKTEST_OUT_DIR/report.json")"
  FINDINGS_SUMMARY="$(jq -r '(.summary // {}) | "total=\(.total // 0) pass=\(.pass // 0) fail=\(.fail // 0) indeterminate=\(.indeterminate // 0) not_applicable=\(.not_applicable // 0) failed=\(.failed // 0)"' "$CHECKTEST_OUT_DIR/report.json")"
fi

if [ -s "$CHECKTEST_OUT_DIR/baseline-compare.json" ] && jq -e '.counts' "$CHECKTEST_OUT_DIR/baseline-compare.json" >/dev/null 2>&1; then
  BASELINE_SUMMARY="$(jq -r '"\(.status) (counts: new=\(.counts.new) resolved=\(.counts.resolved) persistent=\(.counts.persistent) changed=\(.counts.changed) newly_indeterminate=\(.counts.newly_indeterminate) unmatched_ambiguous=\(.counts.unmatched_ambiguous) not_comparable=\(.counts.not_comparable))"' "$CHECKTEST_OUT_DIR/baseline-compare.json")"
fi

if [ "$CHECK_EXIT" -eq 0 ] && [ "$REPORT_VALID" -eq 1 ]; then
  if [ "$DISPOSITION" = "WARNED" ]; then
    STATUS="policy-warned"
    REASON="policy WARNED — CI succeeds with a visible warning (see CLI disclosure); this is NOT a rule PASS"
  elif [ "$DISPOSITION" = "CLEAR" ]; then
    STATUS="policy-clear"
    REASON="policy CLEAR with disclosed ignored condition(s) or exception(s); CLEAR is not a rule PASS"
  else
    STATUS="success"
    REASON="evaluated; no policy condition matched (or no policy configured); success is NOT a rule PASS — read report.json"
  fi
elif [ "$CHECK_EXIT" -eq 1 ] && [ "$REPORT_VALID" -eq 1 ] && [ "$DISPOSITION" = "BLOCKED" ]; then
  STATUS="policy-blocked"
  REASON="policy BLOCKED — CI fails per configured policy (CLI exit 1)"
elif [ "$CHECK_EXIT" -eq 2 ]; then
  STATUS="no-verdict"
  REASON="analysis reached no verdict (incomplete analysis or no adapter matched); never a silent pass"
else
  STATUS="tool-failure"
  REASON="CheckTest failed before policy evaluation (CLI exit $CHECK_EXIT); see check.stderr"
fi

write_summary "$STATUS" "$CHECK_EXIT" "$REASON"
exit "$CHECK_EXIT"
