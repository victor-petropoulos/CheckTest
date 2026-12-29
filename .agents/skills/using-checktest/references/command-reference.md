# CheckTest command reference

Entry point: [SKILL.md](../SKILL.md) (authoritative agent operating guide).

Command forms below were verified against the CLI `--help` surface (in-repo `npx --yes tsx src/cli/index.ts --help` and built `node dist/src/cli/index.js --help`; package 2.8.0, 2026-12-17). `--help` is ground truth: there is no `--json` flag on `check`. The `check` surface gained `--jest-report <path>` and `--jest-source-revision <rev>` (external Jest `--json` advisory flaky signal, ADR-049) — an older installed binary lacks them. The read-only `plan` probe exists only in a current CLI (an older installed binary has no `plan`). `npx --yes tsx src/cli/index.ts` is the in-repo form; an installed `checktest` binary takes the same arguments but may be an older release — compare `checktest --version` with `package.json` and treat `--help` on the binary in use as ground truth. Observed outputs quoted below were captured at the HEADs noted and should be re-verified before relying on exact values.

## Verified invocations

```bash
npx --yes tsx src/cli/index.ts --help
npx --yes tsx src/cli/index.ts doctor
npx --yes tsx src/cli/index.ts doctor --json
npx --yes tsx src/cli/index.ts doctor --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts
npx --yes tsx src/cli/index.ts doctor --test /tmp/no-such-file.xyz --json
npx --yes tsx src/cli/index.ts doctor --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --adapter typescript-jest-adapter
npx --yes tsx src/cli/index.ts explain --rule CT-INT-001
npx --yes tsx src/cli/index.ts explain --rule CT-INT-001 --json
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --type UNIT
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-02-no-assertion/sample.test.ts --type UNIT
npx --yes tsx src/cli/index.ts check --test tests/fixtures/int003-probes/probe-mixed.test.ts --type UNIT
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-08-callback/sample.test.ts
npx --yes tsx src/cli/index.ts check --test tests/adapters/python/fixtures/pytest_sample.py --adapter python-pytest-adapter
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --rule CT-INT-003
npx --yes tsx src/cli/index.ts check --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --format sarif
npx --yes tsx src/cli/index.ts check --test tests/adapters/python/fixtures/pytest_sample.py --adapter python-pytest-adapter --coverage-report tests/adapters/python/fixtures/coverage_garbage.lcov
npx --yes tsx src/cli/index.ts check --test /tmp/no-such-file.xyz
npx --yes tsx src/cli/index.ts plan --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --json
npx --yes tsx src/cli/index.ts plan --test tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts --type UNIT
npx --yes tsx src/cli/index.ts plan --test README.md
```

Observed: `doctor` basic=0; dispatch on fixture=0 (`typescript-jest-adapter (manifest) resolved`); dispatch `.xyz` `--json`=2 (`adapterId: null`, `decidedBy: "unsupported"`, `reason: "no adapter matched"`, plus `requestedAdapter` when supplied); `explain CT-INT-001`=0, unknown rule=1; `check` case-01 PASS=0; case-02 FAIL=0; probe-mixed PASS+INDETERMINATE=0; case-08 (no `--type`, type UNKNOWN) INDETERMINATE=0; Python pytest sample=0; `--rule CT-INT-003`=0; `--format sarif` emits SARIF 2.1.0=0; garbage coverage → two CT-INT-001 INDETERMINATE=0; `.xyz` check=2 with `analysisStatus: "UNSUPPORTED"`, `evaluationStatus: "FAILED"`, `completeness: "NOT_APPLICABLE"`, no rule verdicts. Unsupported-dispatch envelope (`kind: "check"`, `analysisStatus: "UNSUPPORTED"`, `evaluationStatus: "FAILED"`, `completeness: "NOT_APPLICABLE"`, `reasonCode: "NO_ADAPTER_MATCHED"`): built in the no-adapter path of the `check` command when `resolveAnalysisAdapter` finds no adapter and the run throws `UnsupportedDispatchError`. Emitted only when dispatch throws; in this checkout a single `package.json` manifest resolves the TypeScript adapter for most paths, so verify live instead of assuming that shape.

Bad invocations observed: unknown `--format` → 1 with `unsupported --format 'bogus'; expected one of: json, sarif, html, markdown`; missing `--config` path → 1 with `missing or unreadable --config`.

`check` is the default subcommand (`checktest --test <path>` is equivalent to `checktest check --test <path>`; prefer the explicit `check` form). Run logging is on by default: `check` writes `.checktest/` run logs and creates/updates the `.gitignore` in the working directory with a `.checktest/` entry; `--no-log` suppresses both. Omitting `--rule` evaluates only the default rule `CT-INT-001`; omitting `--type` uses `UNKNOWN`.

`plan` observed (2026-12-08, source HEAD): fixture `--json`=0 (`kind: "plan"`, `schemaVersion: "1.0"`, dispatch `typescript-jest-adapter`/`manifest`, 6 ACTIVE rule entries, `satisfiableRuleIds` `[CT-INT-001, CT-INT-003, CT-INT-004]`); `--type UNIT`=0 (`declaredType: "UNIT"`, command gains `--type UNIT`); `README.md`=2 with the JSON payload on stdout and empty stderr; missing file=2 with the same payload; no `--test`=1 (`--test <path> required`); `--provenance`, `--format`, `--rule`, `--all-rules`=1 (`unknown argument '<flag>'`); invalid `--type`=1 (`invalid --type 'BOGUS'`); `--help`=0; `--json` explicit=0 and the default output (no `--json`) is byte-identical.

## Multi-file loop (one check per file)

```bash
files=(tests/fixtures/ct-int-001/case-01-standard-assertion/sample.test.ts tests/adapters/python/fixtures/pytest_sample.py)
out=$(mktemp -d); i=0
while IFS= read -r f; do
  i=$((i+1))
  npx --yes tsx src/cli/index.ts check --test "$f" > "$out/$i-$(basename "$f").json"
  printf '%s exit=%s\n' "$f" "$?"
done < <(printf '%s\n' "${files[@]}" | LC_ALL=C sort)
```

## Report fields (observed, not a second schema)

JSON `schemaVersion: "0.6"` (`REPORT_SCHEMA_VERSION` in `src/reporters/json.ts`; schema const in `schemas/checktest-report.schema.json`; wire bumped 0.5 → 0.6 by ADR-049; additive-only — nothing removed, renamed or reshaped). Envelope: `test{}`, `analysisStatus`, `evaluationStatus`, `completeness`, `scope`, `test_type{value,source}`, `capabilities{}`, `evidence{}`, `ruleResults[]`, `testResults[]`, `summary{total,pass,fail,indeterminate,not_applicable,failed}`, plus the optional envelope keys `adapter`, `decidedBy`, `deprecatedSince`, `reasonCode`, and `reason`; `test{}` itself may also carry `manifestFramework` (the manifest-declared framework from package.json, distinct from the collector-identified `framework`). `doctor`/`explain` payloads carry `kind: "doctor"|"explain"`; `check` envelope observed without `kind` on the normal path. Evidence record: `value`, `availability` (`KNOWN|UNKNOWN|NOT_APPLICABLE`), `provenance` (`DIRECT|DERIVED|EXTERNAL`), `source`, `collector_version`, `scope`, `coverage{status COMPLETE|PARTIAL|UNAVAILABLE,...}`, `location`, `evidenceStrength` (`SYNTAX_OBSERVED|EXECUTION_ESTABLISHED|UNSUPPORTED`). Finding: `rule_id`, `result` (`PASS|FAIL|INDETERMINATE|N/A`), `reason`, `evidence[]`, `ruleStatus`, `description`, `rationale`, `limitations`, `docsUrl`, `test_id`, `location`. `analysisStatus` and `evaluationStatus` are lifecycle states, not verdicts. Omitted `evidenceStrength` must not be read as EXECUTION_ESTABLISHED. Authoritative schema/contract: `docs/product-contract.md`.

## Plan probe (read-only)

`plan` answers "which registered rules can this one file satisfy, and what does `check` need for the rest" without evaluating anything. There is no per-rule readiness guesswork and no default rule scope: the payload is the probe.

```bash
npx --yes tsx src/cli/index.ts plan --test <file> [--type <TYPE>] [--adapter <id>] [--json]
```

- `--json` is accepted explicitly; JSON is the only format, so output is identical with or without it. `--type` is caller-declared (default `UNKNOWN`, never inferred). `--adapter` forces dispatch. Every other flag (`--provenance`, `--format`, `--rule`, `--all-rules`, external-evidence flags, `--config`) is an unknown argument → exit 1.
- Writes no report, no provenance manifest, no run log; runs no rule evaluations (the payload has no `ruleResults`/`evaluationStatus`/`testResults`); never executes `check`.
- Payload: `kind: "plan"`, its own `schemaVersion: "1.0"` (the report `0.6` stays report-only), `dispatch{adapterId,decidedBy,reason}`, `test{file,declaredType}`, `analysis{status,completeness}`, `declarations{count,items[{id,name,line,declaration}]}`, `rules[]`, `satisfiableRuleIds[]`, and — when any rule is satisfiable — `suggestedCommand` + `advisory`.
- Per-rule entry: `{id, applies_to, required_evidence, readiness, requiredFlags[]}`. `id`/`applies_to`/`required_evidence` are verbatim rule metadata. `readiness: "source-satisfiable"` iff every `required_evidence` is source-derivable; otherwise `"missing-external-evidence"` with `requiredFlags` naming EACH flag the rule needs (`--coverage-report`, `--mutation-report`; CT-FRESH-001 needs both).
- `satisfiableRuleIds` lists source-satisfiable rules in registry order. `suggestedCommand` is ONE advisory `checktest check --test <path> [--type <declared>] --rule <id>…` string: advisory only — verify the binary name and paths in your own environment; it never embeds `npx tsx`, placeholder paths, or missing-evidence flags. It includes `--type` only when `--type` was passed to `plan`, so add the declared `--type` to the `check` command either way.
- The rule list is derived from the registry at runtime (ACTIVE only; DRAFT/DEPRECATED excluded), never a hardcoded snapshot. Zero ACTIVE rules → exit 0, `rules: []`, stderr warning.
- Applicability is not run here: the `applies_to` field shows, per rule, what a declared type would mean. `UNKNOWN` test type evaluates to `INDETERMINATE`, never `N/A` — the plan shows the consequence, `check` is where it happens.

## Missing-contract flow (no explicit rule scope)

When the project or task contract does not state which rules apply, follow the missing-contract branch in the skill's basic workflow, step 6 ([SKILL.md](../SKILL.md)) — an autonomous ladder, not an owner round-trip:

1. Explicit scope/type in the task contract → use exactly that.
2. Dispatcher silent on scope/type/skill details (backup mode — the tester/executor self-derives): inspect the target test file(s) (imports/framework, declaration structure, assertion style) and record the type basis as `file:line`; declare `--type` from the inspected basis (never filename inference); run `plan --test <file> --type <TYPE> --json`; select exactly `satisfiableRuleIds` (each `readiness: "source-satisfiable"`); run `check` once per file with those `--rule` flags + `--type`. Report verbatim: plan exit/output summary, check exit code, `adapter`/`decidedBy`, `analysisStatus`, `evaluationStatus`, `completeness`, verdict counts per rule, unsupported/indeterminate cases, evidence provenance (command lines + revisions), type basis, and missing-external rules with `requiredFlags`.
3. Escalate only if genuinely underdetermined after inspection: no reliable type basis, zero satisfiable rules, external-evidence rules (COV/MUT/FRESH) wanted but artifacts absent, unsupported adapter/language. Escalation = evidence + options, never a bare stop, never a guess-run.

Older binary without `plan`: `doctor --test <path>` for dispatch, then `checktest explain --rule <id>` per ACTIVE candidate, then classify `required_evidence` the same way (same autonomous ladder; declare `--type` from the inspected basis and run `check` on the source-satisfiable set). Invariants: never guess a run, never a baked default, never habitual `--all-rules`; `suggestedCommand` is advisory only; `plan` is a read-only probe; exit `0` is not PASS; INDETERMINATE/UNSUPPORTED are never reported as PASS/FAIL; dispositions stay separate from verdicts.

## Baseline commands (`create` / `validate` / `compare` / `update`)

```bash
npx --yes tsx src/cli/index.ts baseline create   --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]
npx --yes tsx src/cli/index.ts baseline update   --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]
npx --yes tsx src/cli/index.ts baseline validate [--baseline <path>] [--json]
npx --yes tsx src/cli/index.ts baseline compare  --test <path> [check flags] [--baseline <path>] [--repository-id <id>] [--json]
```

- `--baseline <path>` — baseline file; default `.checktest/baseline.json`. No implicit discovery: a missing file at the selected path is an explicit error (exit 2), never an empty baseline.
- `--repository-id <id>` — caller-supplied `repository.id` (never inferred): recorded by `create`/`update`, supplies the current-side id for `compare`; rejected for `validate` (exit 1).
- `--json` — machine-readable payload (`kind: "baseline"`).
- Check flags (`--test`, `--type`, `--rule`, `--config`, …) pass through for `create`/`update`/`compare`; `--config` is the explicit-path flag only (no auto-discovered config). `--format` and `--provenance` are rejected (exit 1).
- `create` writes a new baseline and refuses an existing target (exit 2; existing file stays byte-identical). `update` atomically replaces an existing **valid** baseline; a missing/invalid target is rejected unchanged. `validate` and `compare` are strictly read-only. No baseline command writes run logs or edits `.gitignore`; `check` never updates a baseline.
- Writes follow temp → validate → atomic place; any failure preserves the prior baseline byte-identical and removes the temp file.
- `compare` (P3.3/P3.4): validates the baseline and current run, evaluates the 8 comparability inputs, and reports status `COMPARABLE` / `PARTIAL` / `NOT_COMPARABLE` with the 9 comparison categories (`new`, `resolved`, `persistent`, `changed`, `newly indeterminate`, `newly applicable`, `no longer applicable`, `unmatched/ambiguous`, `not comparable`), counts, and per-finding entries (before → after + reason). Any incompatible input → `NOT_COMPARABLE` with no finding delta; any unknown input (absent `repository.id`, incomplete analysis, rule/adapter/config changes) → `PARTIAL`, never `resolved`. `FAIL → INDETERMINATE` is `newly indeterminate`, never `resolved`. Exits 0 for all three statuses. Comparison reporting (P3.5) is rendered by `src/baseline/report.ts`: JSON and human output agree on counts and entries; human output shows the comparability breakdown and per-category entries. `.checktest/` is auto-gitignored, so committing a baseline at the default path needs a `.gitignore` negation or `--baseline <path>`.
- Authoritative contract: `docs/baseline-contract.md` (v1, ADR-053). Pinned by `tests/baseline/`.

## Exit-code matrix

| Command    | 0                                                                                     | 1                                                              | 2                                                                        |
| ---------- | ------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `check`    | ≥1 scope reached verdict (FAIL included)                                              | usage error / crash                                            | no verdict (no recognized tests, failed analyses, unresolvable dispatch) |
| `doctor`   | diagnostic success                                                                    | usage error                                                    | unresolvable dispatch probe                                              |
| `explain`  | rule printed                                                                          | missing/unregistered rule                                      | none                                                                     |
| `plan`     | probe succeeded (zero ACTIVE rules included: `rules: []` + stderr warning)            | usage error (unknown flag, missing `--test`, invalid `--type`) | unresolvable dispatch (JSON payload on stdout before exit)               |
| `baseline` | success, including `compare`'s `COMPARABLE`/`PARTIAL`/`NOT_COMPARABLE` classification | usage error (bad flag/value, missing `--test`, unknown rule)   | baseline missing/invalid/unsupported, no adapter, or write failure       |

CI gating is policy above the CLI; exit 0 is not PASS.

## External evidence

Flags verified in `--help` (captured live 2026-12-12 at HEAD `3f9f44c`): `--coverage-report <path>`, `--coverage-map <from>=<to>` (repeatable), `--per-test-run`, `--per-declaration-coverage` (opt-in; effective only with `--coverage-report`), `--source-revision <rev>`, `--mutation-report <path>`, `--mutation-source-revision <rev>`, `--jest-report <path>`, `--jest-source-revision <rev>`, `--config <path>`. Revision mismatch → UNKNOWN/INDETERMINATE, never FAIL from stale evidence. Mutation evidence is file-level only; a matching map is required. Legacy provider keys (`source_revision`/`sourceRevision`/`revision`) are library API only, not CLI-reachable (`docs/limitations.md` §19).

**Jest advisory flaky signal (ADR-049).** `--jest-report <path>` attaches a user-supplied Jest `--json` report (jest is not a CheckTest dependency; supported shape: jest 29.7.0 `--json` only) and adds an OPTIONAL, present-only advisory `flaky_signal` record to per-declaration evidence (`applyJestReport` in `src/providers/jest.ts`). Advisory-only: it never gates verdicts, evaluation status, or exit codes. Unknown-shape or other-major (jest 30+) reports → INDETERMINATE (validated before derivation, never fabricated). `--jest-source-revision` mismatch or `unknown` → UNKNOWN (no stale signal), mirroring the coverage provider's revision gate. Duplicate titles, multiple assertion rows sharing the (file, title) key, and `it.each` row titles → INDETERMINATE, never guessed. A missing or malformed report leaves the envelope untouched. A derived signal is a within-report disagreement (stop-on-pass inference: `status: 'passed'` with `invocations > 1`), not a measured flake rate; never join records across revisions by line id.

**Loop-assertion execution proof (ADR-048).** CT-INT-003 FAIL/INDETERMINATE with the loop-candidate reason (`candidate supplied for execution-proof adjudication`): attach a per-declaration proof. TypeScript: `--coverage-report <istanbul/c8 json> --coverage-map <file>=<file> --per-test-run --per-declaration-coverage --source-revision <HEAD>` (revision must match the analyzed HEAD). Python: scoped path `--coverage-report <coverage.py json / lcov> --coverage-map <file>=<file> --per-test-run` (the artifact's `source_revision` carries the revision; `--per-declaration-coverage` is a no-op for the Python adapter). Valid Tier-1 proof + all-candidate reasons → PASS; stale revision → not admissible → INDETERMINATE (never fabricate); empty-collection loop or `forEach` callback + valid proof → FAIL (not candidates). Kill-switch, one cycle, default ON: config file `{"rules": {"CT-INT-003": {"execution_proof": false}}}` (via `--config <path>`) restores the legacy verdicts. Plan D.1 DIRECT tier: an identifier/member-expression loop with a preceding straight-line strict size assert (TS: `toBeGreaterThan(0)`, `toBeGreaterThanOrEqual(1)`, `toHaveLength(n>0)`, `not.toHaveLength(0)`, `.length toEqual(n>0)`; Python: `assert len(x) > 0` / `>= 1` / `== n (n>0)`, local identifier) establishes with **no** coverage artifact — the collector emits the DIRECT `execution_proof` (`source_tier: 'direct-static-size'`). Mutation/alias/shadow/reassign between assert and loop, conditional or in-loop size asserts, TS index-for bound, `for-in` via `Object.keys`, and Python `len(obj.items())` stay unestablished (FAIL). Precedence: admissible EXTERNAL run proof > DIRECT static > stale/absent (stale EXTERNAL treated as absent). The kill-switch disables both tiers. Pinned: `tests/cli-plan-d1-identifiers.test.ts` (22 cases).

## Rationalization table

| Rationalization             | Reality                                         |
| --------------------------- | ----------------------------------------------- |
| Exit 0 means pass.          | 0 = verdict produced; FAIL also exits 0.        |
| UNSUPPORTED = broken test.  | No analysis path; out of evidence, not failure. |
| INDETERMINATE is soft FAIL. | Separate bucket; converting it overclaims.      |
| Golden passed.              | Only for that adapter + declared completeness.  |
| CheckTest FAIL ⇒ edit test. | Advisory; independent judgment wins.            |
| I know supported forms.     | Ask `doctor --json`; inventories change.        |
| Plan marked it ready.       | Readiness only; plan runs no evaluation.        |

Red flags: "FAIL so test is wrong"; "exit 0, all good"; collapsing UNSUPPORTED/INDETERMINATE into FAIL/PASS; "golden passed" without adapter/completeness; claiming gate/merge decision from output; presenting mismatched-revision evidence as current.

## Handoff template

```text
CheckTest: run / not run (why). Scope: <file(s)>. Adapter/framework: <id>/<name>.
Evidence: <sources + revisions>. Verdict counts: <PASS/FAIL/INDETERMINATE/N/A>.
analysisStatus: <...>; evaluationStatus: <...>; completeness: <...>.
Unsupported: <...>. Incomplete: <...>. Diagnostics: <...>.
Findings: <rule + location>. Dispositions: <...> (verdicts unchanged).
Remediation: <what/why>. Rerun: <yes/no + result>. Report: <path or stdout capture>.
```

Interpretation semantics: [result-interpretation.md](result-interpretation.md). Failure diagnosis: [troubleshooting.md](troubleshooting.md). Worked scenarios: [examples.md](examples.md).

Authoritative product docs: `docs/product-contract.md`, [docs/evaluation-model.md](../../../../docs/evaluation-model.md), [docs/architecture.md](../../../../docs/architecture.md), [docs/rules/catalog.md](../../../../docs/rules/catalog.md), [docs/limitations.md](../../../../docs/limitations.md).
