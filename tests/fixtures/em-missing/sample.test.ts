// Case EM-MISSING — missing coverage report (adversarial, Phase 1d).
//
// No --coverage-report flag supplied. The CLI / engine should treat this as
// missing evidence: no line_coverage record, INDETERMINATE verdict, no
// fabricated zero.
import { it } from 'vitest';

it('simple test with no coverage data', () => {
  // No assertions — this would be a zero-assertion test, but with missing
  // coverage the engine must not fabricate a zero.
});
