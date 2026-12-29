import { parseReportForView, repoRelativePath, MALFORMED_REPORT_MESSAGE } from '../../src/reporters/shared';

describe('isRecord (via parseReportForView behavior and direct contract)', () => {
  // isRecord is not exported, but we assert its contract through parseReportForView
  // which rejects non-records. We also import it indirectly by testing the guard.
  it('accepts plain objects and rejects arrays/null/primitives via parseReportForView', () => {
    expect(parseReportForView(null as unknown as string).ok).toBe(false);
    expect(parseReportForView([] as unknown as string).ok).toBe(false);
    expect(parseReportForView('not json').ok).toBe(false);
    expect(parseReportForView(42 as unknown as string).ok).toBe(false);
  });
});

describe('parseReportForView', () => {
  const valid = {
    analysisStatus: 'ANALYZED',
    ruleResults: [],
  };

  it('accepts a valid parsed object', () => {
    const res = parseReportForView(valid);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.report.analysisStatus).toBe('ANALYZED');
      expect(res.report.ruleResults).toEqual([]);
    }
  });

  it('accepts a valid JSON string', () => {
    const res = parseReportForView(JSON.stringify(valid));
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.report.analysisStatus).toBe('ANALYZED');
    }
  });

  it('accepts a report with testResults and evidence as valid shapes', () => {
    const res = parseReportForView({
      analysisStatus: 'ANALYZED',
      ruleResults: [],
      testResults: [],
      evidence: { foo: 1 },
    });
    expect(res.ok).toBe(true);
  });

  it('rejects malformed JSON string', () => {
    const res = parseReportForView('{not json');
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects non-object JSON (array/string/number/null)', () => {
    expect(parseReportForView('[]')).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
    expect(parseReportForView('"hello"')).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
    expect(parseReportForView('123')).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
    expect(parseReportForView('null')).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects missing analysisStatus', () => {
    const res = parseReportForView({ ruleResults: [] });
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects analysisStatus of wrong type', () => {
    const res = parseReportForView({ analysisStatus: 1, ruleResults: [] });
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects missing ruleResults', () => {
    const res = parseReportForView({ analysisStatus: 'ANALYZED' });
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects ruleResults of wrong type', () => {
    const res = parseReportForView({ analysisStatus: 'ANALYZED', ruleResults: {} });
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects testResults when present but not an array', () => {
    const res = parseReportForView({ analysisStatus: 'ANALYZED', ruleResults: [], testResults: {} });
    expect(res).toEqual({ ok: false, message: MALFORMED_REPORT_MESSAGE });
  });

  it('rejects evidence when present but not a record (array/null)', () => {
    expect(parseReportForView({ analysisStatus: 'ANALYZED', ruleResults: [], evidence: [] })).toEqual({
      ok: false,
      message: MALFORMED_REPORT_MESSAGE,
    });
    expect(parseReportForView({ analysisStatus: 'ANALYZED', ruleResults: [], evidence: null })).toEqual({
      ok: false,
      message: MALFORMED_REPORT_MESSAGE,
    });
  });

  it('does not throw on malformed input (fail-safe)', () => {
    const badInputs: unknown[] = ['', '{', '[]', 'null', 'true', 0, NaN];
    for (const input of badInputs) {
      expect(() => parseReportForView(input as string)).not.toThrow();
    }
  });
});

describe('repoRelativePath', () => {
  it('returns undefined for empty/non-string/whitespace input', () => {
    expect(repoRelativePath('')).toBeUndefined();
    expect(repoRelativePath('   ')).toBeUndefined();
    expect(repoRelativePath(undefined)).toBeUndefined();
    expect(repoRelativePath(null)).toBeUndefined();
    expect(repoRelativePath(42)).toBeUndefined();
  });

  it('accepts a simple repo-relative path and marks it linkable', () => {
    expect(repoRelativePath('src/index.ts')).toEqual({ path: 'src/index.ts', linkable: true });
  });

  it('normalizes backslashes and dot segments', () => {
    expect(repoRelativePath('src\\foo\\bar.ts')).toEqual({ path: 'src/foo/bar.ts', linkable: true });
    expect(repoRelativePath('./src/foo.ts')).toEqual({ path: 'src/foo.ts', linkable: true });
    expect(repoRelativePath('src/./foo.ts')).toEqual({ path: 'src/foo.ts', linkable: true });
  });

  it('rejects traversal segments', () => {
    expect(repoRelativePath('../secret.ts')).toBeUndefined();
    expect(repoRelativePath('src/../../secret.ts')).toBeUndefined();
    expect(repoRelativePath('..')).toBeUndefined();
  });

  it('rejects URI-scheme and protocol-relative paths', () => {
    expect(repoRelativePath('javascript:alert(1)')).toBeUndefined();
    expect(repoRelativePath('data:text/html,hi')).toBeUndefined();
    expect(repoRelativePath('http://evil.com/x')).toBeUndefined();
    expect(repoRelativePath('https://evil.com/x')).toBeUndefined();
    expect(repoRelativePath('file:///etc/passwd')).toBeUndefined();
    expect(repoRelativePath('//evil.com/x')).toBeUndefined();
  });

  it('allows a colon in a filename (not a URI scheme)', () => {
    expect(repoRelativePath('src/weird:name.test.ts')).toEqual({ path: 'src/weird:name.test.ts', linkable: true });
  });

  it('resolves an absolute path inside cwd to a repo-relative path', () => {
    const abs = `${process.cwd()}/src/core/identity.ts`;
    const res = repoRelativePath(abs);
    expect(res).toBeDefined();
    expect(res?.path).toBe('src/core/identity.ts');
    expect(res?.linkable).toBe(true);
  });

  it('rejects an absolute path outside cwd', () => {
    expect(repoRelativePath('/etc/passwd')).toBeUndefined();
    expect(repoRelativePath('/tmp/outside.ts')).toBeUndefined();
  });

  it('rejects windows-style absolute paths outside/unknown', () => {
    expect(repoRelativePath('C:/Users/secret/a.ts')).toBeUndefined();
  });

  it('marks generated/external directories as not linkable but still returns the path', () => {
    expect(repoRelativePath('node_modules/pkg/index.js')).toEqual({
      path: 'node_modules/pkg/index.js',
      linkable: false,
    });
    expect(repoRelativePath('dist/index.js')).toEqual({ path: 'dist/index.js', linkable: false });
    expect(repoRelativePath('build/out.js')).toEqual({ path: 'build/out.js', linkable: false });
    expect(repoRelativePath('coverage/lcov.info')).toEqual({ path: 'coverage/lcov.info', linkable: false });
    expect(repoRelativePath('.git/config')).toEqual({ path: '.git/config', linkable: false });
    expect(repoRelativePath('.checktest/run.json')).toEqual({ path: '.checktest/run.json', linkable: false });
  });

  it('returns undefined for a path that collapses to empty', () => {
    expect(repoRelativePath('.')).toBeUndefined();
    expect(repoRelativePath('./')).toBeUndefined();
  });
});
