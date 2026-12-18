/**
 * Provider-neutrality guard (docs/policy-contract.md §8, §9 drift gate):
 * no CI provider names or provider/workflow concepts in src/policy/ or
 * src/core/; src/policy/ imports nothing from adapters or the CLI.
 */

import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

const ROOT = join(__dirname, '..', '..', 'src');
const PROVIDER_NAMES = /\b(github|gitlab|bitbucket|circleci|jenkins|travis|azure)\b/i;

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
    .map((entry) => join(dir, entry.name));
}

describe('provider neutrality', () => {
  it('src/policy/ and src/core/ contain no provider names', () => {
    const files = [...tsFiles(join(ROOT, 'policy')), ...tsFiles(join(ROOT, 'core'))];
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (PROVIDER_NAMES.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('src/policy/ imports nothing from adapters or the CLI', () => {
    const offenders: string[] = [];
    for (const file of tsFiles(join(ROOT, 'policy'))) {
      const text = readFileSync(file, 'utf8');
      if (/from\s+['"]\.\.\/adapters|from\s+['"]\.\.\/cli|from\s+['"]\.\.\/providers/.test(text)) {
        offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });
});
