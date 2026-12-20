# Report viewer — user guide

CheckTest can write its report as a single self-contained HTML file you open
locally, offline. This is the **local report viewer**: a presentation-only,
read-only rendering of the analysis output that `check` already produced. It
shows exactly what CheckTest observed; it does not add analysis, compute a
score, or change any outcome.

For the wire contract (what each field in the report means, authoritative
machine interface), read [reporting-contract.md](./reporting-contract.md).
For baseline semantics, [baseline-contract.md](./baseline-contract.md); for
policy disposition, [policy-contract.md](./policy-contract.md). This guide
covers how to generate and read the HTML/Markdown reports; it does not redefine
any of those contracts.

## What it is

- A single generated HTML file. No server, no hosted account, no telemetry,
  no network requests. Open it with any browser.
- **Presentation only.** The viewer never invents evidence, relabels an
  outcome, or re-evaluates a rule. `INDETERMINATE` stays `INDETERMINATE`;
  a missing evidence record is shown as "not available", never as a zero or a
  PASS.
- **Limitations come first.** Completeness status and every limitation are
  shown before the findings list, so an incomplete analysis is never hidden
  below the results.
- **No overall test-quality claim.** The report shows rule outcomes,
  completeness, evidence, and (when supplied) baseline and policy states.
  A `PASS` on a rule means that rule's condition was met on the recorded
  evidence — it does not mean the test or application is correct. CheckTest
  is not a test runner, coverage tool, or quality score.
- **Sensitive local artifact.** The report contains file paths, test names,
  and source excerpts. It is not uploaded anywhere; retention is yours
  (local filesystem or CI artifact store). Do not commit generated reports.

The report's sections follow a fixed order (the _information hierarchy_):
**1. Analysis completed → 2. Scope → 3. Limitations → 4. Findings → 5. Evidence → 6. Baseline changes → 7. Policy action**. Steps 6 and 7 appear
with content only when a baseline comparison was run and policy was
evaluated, respectively; otherwise they state so explicitly. The structure is
specified in [report-viewer-spec.md](./report-viewer-spec.md) (design doc).

## Generating a report

`check` writes the report to stdout. The default `--format` is `json`
(authoritative machine interface); `--format html` and `--format markdown`
produce the human-readable presentations:

```sh
# Offline HTML report (open the .html file in a browser)
checktest check --test path/to/your.test.ts --type UNIT --format html \
  > checktest-report.html

# Concise Markdown summary (share in a PR/issue)
checktest check --test path/to/your.test.ts --type UNIT --format markdown \
  > checktest-report.md
```

`--type` is declared by you and never inferred from the file; the default
`UNKNOWN` leaves applicability undecided and yields `INDETERMINATE`.

### With a baseline comparison

`check` also accepts `--baseline <path>`, which loads a baseline file
(created by `baseline create`) and embeds the P3.5 comparison result in the
HTML/Markdown view only:

```sh
checktest baseline create --test path/to/your.test.ts --type UNIT \
  --baseline my-baseline.json
checktest check --test path/to/your.test.ts --type UNIT \
  --format html --baseline my-baseline.json > with-baseline.html
```

Rules for `--baseline`:

- Explicit-only: no default path, and `check` never creates or updates a
  baseline.
- Only with `--format html` or `--format markdown`; with `json` or `sarif`
  it is a usage error (exit 1) — the JSON/SARIF envelope is unchanged.
- View-only: the comparison appears in section 6; the envelope, exit codes,
  and all rule outcomes are identical to the same run without `--baseline`.
- Comparability is evaluated before any delta. When a comparability input is
  unknown (for example the repository identity is not recorded on the
  current side), the section shows `Comparison status: PARTIAL` with the
  partial input — no `resolved` counts are produced from an incomplete
  comparison. Full semantics: [baseline-contract.md](./baseline-contract.md)
  §5.

Exit codes are the standard `check` ones: `0` when a verdict was reached
(including `FAIL`), `2` when no verdict was reached, `1` on usage error
(including `--baseline` with an unsupported `--format`).

## Reading the report

### 1. Analysis completed

`analysisStatus` (`SUCCESS` / `UNSUPPORTED` / `FAILED`), `evaluationStatus`,
`completeness`, schema version, and run identity. An `INCOMPLETE` or
`UNSUPPORTED` analysis is flagged here, before you reach the findings.

### 2. Scope

What was analyzed: the file, declared test type and its source
(`EXPLICIT` / `INFERRED` / `DEFAULT`), the adapter and dispatch layer
(`decidedBy`), which rules were evaluated, the config fingerprint, and
repository/revision state when recorded. "repository not recorded" means the
run did not record one — it is never assumed.

### 3. Limitations

Every capability, evidence, and rule limitation for this run, listed
before any finding. Wording here is literal: an `UNKNOWN`-availability
evidence record says so, and a PARTIAL coverage status says so — a missing
value is not zero.

### 4. Findings

Plain outcome counts (`PASS n · FAIL n · INDETERMINATE n · N/A n` — counts,
never a score), the filter controls, and one row per finding. Expanding a
finding shows its nine detail fields: rule name/ID, outcome (+ the deciding
reason code for `INDETERMINATE`), subject identity, evidence observed,
evidence **not** available, reason code, the rule-authored explanation
(verbatim, with the note that the viewer does not generate or rewrite it),
provenance (collector/adapter, rule version, config fingerprint, run
identity, finding identity), and the run-specific evaluation limitations
— kept distinct from the rule's static limitations text.

### Filters (shareable)

Four axes: **File**, **Test**, **Rule**, **Outcome**. Combining axes is
AND; options within an axis are OR. Filters hide rows only — they never
change an outcome, and sections 1–3 stay visible while filtering. An empty
filter result shows "No findings match the current filters" with the active
filter list.

Filter state is written to the URL fragment (`#filters?rule=CT-INT-001&
outcome=FAIL&...`), so you can copy the URL to share a filtered view offline;
the fragment carries filter selections only, never report data. The outcome
filter offers only the four CheckTest outcomes — policy dispositions are a
separate section, never a filter option.

### 5. Evidence

File-level evidence context (what the report's evidence records say, with
availability/coverage/provenance labels and a plain-language note of what a
record does or does not establish). Per-finding evidence is in each
finding's detail view.

### 6. Baseline changes

Only when `--baseline` was supplied and the comparison ran. Shows the
comparison status (`COMPARABLE` / `PARTIAL` / `NOT_COMPARABLE` with the
inputs that limited it) and the nine comparison categories with recorded
counts — `newly indeterminate` is its own category, never "resolved";
`no longer applicable` is not a defect resolution; `unmatched/ambiguous`
entries are listed as unmatched. Without a baseline the section says
"No baseline supplied — no comparison performed", which is neither
`CLEAR` nor "everything persistent".

### 7. Policy action

Only when policy was evaluated (CI integration; see
[ci-contract.md](./ci-contract.md)). Shows the per-condition dispositions
(`BLOCK` / `WARN` / `IGNORE`) and the aggregate CI result
(`BLOCKED` / `WARNED` / `CLEAR`), labelled as policy disposition — not as a
test outcome. `CLEAR` means no policy condition blocked or warned; it never
means the rule verdicts passed. When no policy was evaluated the section
says so.

### Source locations and safety

Source locations are repo-relative. Line numbers appear only when reliable;
approximate locations carry a visible `~line N (approximate)` marker and
unavailable ones say `location unavailable` — always as text, never colour
alone. No links reach into `node_modules/`, build output, or external URLs;
report rules are never rewritten to hide a limitation.

## Representative output

Commands below were executed against this repository's own test fixture
(`tests/fixtures/int003-probes/probe-mixed.test.ts`, two declarations: one
straight-line assertion, one assertion nested in a callback). Excerpts are
verbatim from the generated HTML/Markdown (text content, tags stripped);
the full HTML is a self-contained ~24 KB file you generate yourself with the
commands in the next section. No screenshots: the environment producing
this doc has no browser, and the structural wireframes in
[report-viewer-spec.md](./report-viewer-spec.md) §9 describe the layout.

### HTML report, excerpt (sections 1, 4, 6, 7)

```text
1. Analysis completed
   analysisStatus SUCCESS   evaluationStatus EVALUATED   completeness COMPLETE
   schemaVersion 0.6   run identity run:46443facbaec700a

2. Scope
   analyzed file tests/fixtures/int003-probes/probe-mixed.test.ts
   test type UNIT (source: EXPLICIT)
   adapter typescript-jest-adapter (decidedBy: manifest)
   rules evaluated CT-INT-001 — status: active
   config fingerprint sha256:c374d038...

3. Limitations  (all limitations listed here before any finding)
   - capability assertion_forms : PARTIAL
   - evidence assertion_count : availability UNKNOWN; coverage PARTIAL —
     framework 'jest' derived from bare-global test declarations ...
   - rule CT-INT-001 : partial (EVIDENCE_INCOMPLETE)

4. Findings
   Outcome counts (plain counts, no score): PASS 1 · FAIL 0 · INDETERMINATE 1 · N/A 0
   Filters: File [v]  Test [v]  Rule [v]  Outcome [v]   [clear all]

   CT-INT-001  PASS  tests/.../probe-mixed.test.ts — established scope
     Reason code THRESHOLD_SATISFIED — Numeric metric met pass_at_least on sufficient evidence.
     Evidence observed: assertion_count value 1; availability KNOWN; coverage COMPLETE;
       provenance DIRECT; strength EXECUTION_ESTABLISHED.

   CT-INT-001  INDETERMINATE  tests/.../probe-mixed.test.ts — unestablished scope
     Reason code EVIDENCE_INCOMPLETE — deciding reason; limitation kinds: partial.
     Evidence not available: assertion_count — availability UNKNOWN —
       assertion is inside a callback; callback execution cannot be established
       statically (not a zero; never a negative result).

6. Baseline changes
   No baseline supplied — no comparison performed.

7. Policy action
   Policy disposition not available — policy was not evaluated.

   footer: Local, offline, sensitive artifact. This report may contain file paths,
   test names, or source excerpts. It is not uploaded by CheckTest; retention is
   controlled by the local filesystem or CI artifact store that receives it.
   Do not commit generated reports.
```

### Same run with `--baseline` (section 6, verbatim)

With a baseline created for the same test (baseline `--repository-id`
recorded; the `check` side records none), the comparison is PARTIAL on the
repository-identity input:

```text
6. Baseline changes
   baseline revision: not recorded · current revision: not recorded
   Comparison status: PARTIAL
   partial comparability: REPOSITORY_IDENTITY_UNKNOWN

   Counts by category (recorded counts)
   new 0 · resolved 0 · persistent 2 · changed 0 · newly indeterminate 0 ·
   newly applicable 0 · no longer applicable 0 · unmatched/ambiguous 0 ·
   not comparable 0

   persistent:
   CT-INT-001 PASS → PASS — matched finding with materially equivalent
   outcome (PASS) (EQUIVALENT_OUTCOME)
   CT-INT-001 INDETERMINATE → INDETERMINATE — matched finding with
   materially equivalent outcome (INDETERMINATE) (EQUIVALENT_OUTCOME)
   Baseline changes are distinct from the findings list and never rewrite
   a finding's outcome.
```

### Markdown summary (verbatim, full)

`check --format markdown` emits the same hierarchy compactly — the run above
produces:

```markdown
# CheckTest report — run:46443facbaec700a

## 1. Analysis completed

- analysisStatus: SUCCESS
- evaluationStatus: EVALUATED
- completeness: COMPLETE
- schemaVersion: 0.6

## 4. Findings

Outcome counts (plain counts, no score): PASS 1 · FAIL 0 · INDETERMINATE 1 · N/A 0
Findings by rule:

- CT-INT-001 (assertion-required): PASS 1 · FAIL 0 · INDETERMINATE 1 · N/A 0

Findings:

1. CT-INT-001 — PASS — tests/fixtures/int003-probes/probe-mixed.test.ts —
   established scope — reason code `THRESHOLD_SATISFIED`
2. CT-INT-001 — INDETERMINATE — tests/fixtures/int003-probes/probe-mixed.test.ts —
   unestablished scope — reason code `EVIDENCE_INCOMPLETE`

## 6. Baseline changes

No baseline supplied — no comparison performed.

## 7. Policy action

Policy disposition not available — policy was not evaluated.
```

(Sections 2–5 of the Markdown summary contain the same scope/limitation/evidence
lines as the HTML report; abridged here.)

## Reproduce it yourself

```sh
# From this repository (build first)
npm run build
node dist/src/cli.js check --test tests/fixtures/int003-probes/probe-mixed.test.ts \
  --type UNIT --format html --no-log > checktest-report.html
open checktest-report.html        # macOS; or open the file in any browser

# Same, with a baseline view
node dist/src/cli.js baseline create --test tests/fixtures/int003-probes/probe-mixed.test.ts \
  --type UNIT --baseline my-baseline.json --repository-id my-repo --no-log
node dist/src/cli.js check --test tests/fixtures/int003-probes/probe-mixed.test.ts \
  --type UNIT --format html --baseline my-baseline.json --no-log > with-baseline.html
```

The installed CLI (`npm i -g checktest-cli`) behaves identically; use
`checktest` in place of `node dist/src/cli.js`.

## What this viewer deliberately does not say

- No leading score, grade, or percentage, anywhere in the report.
- "No findings" or `CLEAR` is never read as "the test is correct."
- Disappearing findings are not automatically `resolved` (see
  [baseline-contract.md](./baseline-contract.md) §4).
- Policy `CLEAR` / `IGNORE` never rewrites a rule outcome
  ([policy-contract.md](./policy-contract.md) §2).
- `INDETERMINATE` is never nudged toward PASS or FAIL; it states the
  deciding reason code and the limitation kinds.

Accessibility and large-report validation for the shipped viewer, including
documented manual-only surfaces (live screen-reader, rendered contrast) and
the spec §8 lazy-rendering deviation (resolved at Milestone M 2026-12-20:
keep-documented per D-20261220-9; criterion remains UNMET), are recorded in
[report-viewer-a11y-validation.md](./report-viewer-a11y-validation.md).
