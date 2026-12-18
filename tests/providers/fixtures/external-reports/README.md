# Versioned external-report fixtures (P5.5)

Consumed by `tests/providers/external-report-ingestion.test.ts`.

| Fixture                           | Report / supported version                                                       | Advisory or verdict-affecting                                      |
| --------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `coverage-istanbul-v1.json`       | Istanbul `covered` JSON map (unversioned shape, pinned v1)                       | Verdict-affecting (`CT-COV-001`, `CT-INT-003` via execution proof) |
| `coverage-c8-v1.json`             | c8 `files.<path>.coveredLines` JSON (unversioned shape, pinned v1)               | Verdict-affecting (`CT-COV-001`)                                   |
| `coverage-vitest-shape-a-v1.json` | Raw Vitest `coverage-final.json` shape A flat map (unversioned shape, pinned v1) | Verdict-affecting (`CT-COV-001`)                                   |
| `coverage-lcov-v1.lcov`           | lcov tracefile text (unversioned, pinned v1)                                     | Verdict-affecting (`CT-COV-001`)                                   |
| `stryker-schema-v1.json`          | Stryker mutation report schemaVersion `1.0`                                      | Verdict-affecting (`CT-MUT-001`)                                   |
| `stryker-schema-v2.json`          | Stryker mutation report schemaVersion `2`                                        | Verdict-affecting (`CT-MUT-001`)                                   |
| `jest-json-29.7.0.json`           | Jest `--json`, jest 29.7.0 only (ADR-049)                                        | Advisory only (`flaky_signal`)                                     |

Each fixture carries at least one unknown optional field to prove unknown optional fields are ignored safely. See `docs/external-report-ingestion.md`.
