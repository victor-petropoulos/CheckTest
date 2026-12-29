import { buildPythonTestId } from '../../../src/adapters/python/collector';

describe('python adapter collector identity', () => {
  it('builds the exact test id format including per-line index for same-line declarations', () => {
    expect(buildPythonTestId('tests/fixtures/sample_test.py', 'test_adds', 12, 0)).toBe(
      'tests/fixtures/sample_test.py#test_adds@12:0',
    );

    // Same line, different declaration indexes must produce distinct ids.
    expect(buildPythonTestId('tests/fixtures/sample_test.py', 'test_first', 20, 0)).toBe(
      'tests/fixtures/sample_test.py#test_first@20:0',
    );
    expect(buildPythonTestId('tests/fixtures/sample_test.py', 'test_second', 20, 1)).toBe(
      'tests/fixtures/sample_test.py#test_second@20:1',
    );
  });
});
