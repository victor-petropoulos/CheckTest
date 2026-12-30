/**
 * Deliberate architecture-boundary violation fixture (WP-07 task 6).
 *
 * This file intentionally imports a concrete adapter from a core-layer-shaped
 * location. It is NOT imported by src/ and lives outside the src/ graph.
 * Tests analyze it in isolation to prove dependency-rules catches the edge.
 */
import { collectPythonAnalysis } from '../../../src/adapters/python/adapter';

export function forbiddenCoreToAdapter(): void {
  // The import above is the forbidden edge: core -> adapters.python (runtime).
  void collectPythonAnalysis;
}
