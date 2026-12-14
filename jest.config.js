/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  passWithNoTests: true, // M4: jest exits 1 on zero tests without this; task 1 ships 0 test files
  // T3: `globalSetup` (not `setupFiles`) — the integration suite spawns child
  // CLI processes that inherit the REAL process env, so the log root must be set
  // in the main jest process (setupFiles only reaches the sandbox). Points
  // CHECKTEST_LOG_DIR at one tmp dir for the whole run so `check` never writes
  // `.checktest/` into the repo or appends to the repo `.gitignore`.
  globalSetup: '<rootDir>/tests/setup/checktest-log-isolation.ts',
  // D12: print an explicit SKIPPED SUITES manifest (corpus suites skip when the
  // machine-local validation/ manifest is absent). Reporter derives the list from
  // real runtime results; 'default' keeps jest's own summary.
  reporters: ['default', './jest.skipped-suites-reporter.js'],
  testPathIgnorePatterns: [
    '/node_modules/',
    '/dist/', // tsc emits compiled copies to dist; don't run them twice
    '<rootDir>/.stryker-tmp/', // Stryker sandboxes contain full copies of the suite; never run them
    '<rootDir>/.checktest-sandbox/', // mutation-sandbox working area holds full source copies; never collect tests from it
    // Task 5 fixtures are INPUTS to collectAnalysis, not jest suites. They are
    // named *.test.ts on purpose (plan task-5 file list + task-10 CLI paths),
    // so the directory is excluded from collection rather than renamed.
    '<rootDir>/tests/fixtures/',
    '<rootDir>/.worktrees/', // git worktree checkouts live inside the repo root; never collect their tests
    '<rootDir>/.opencode/scratch/', // WP1.1 validation scratch projects are real Jest/Vitest suites, not repo suites
  ],
};
