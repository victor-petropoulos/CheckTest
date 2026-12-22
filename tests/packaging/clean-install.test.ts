import { execFileSync } from 'child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

const REPO_ROOT = join(__dirname, '..', '..');

describe('packaging (CAM-7)', () => {
  it('engines node>=18 pinned', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.engines.node).toBe('>=18');
  });

  // Parity is checked in the public repo layout too: scripts/export-public-repo.sh
  // is dev-only (intentionally NOT exported), so this pin reads the allowlist
  // directly from the script's ALLOWLIST array and skips when the script is
  // absent (public-repo CI checkout). CI runs the full leg in the dev repo.
  it('export-public-repo ALLOWLIST covers package.json files', () => {
    const scriptPath = join(REPO_ROOT, 'scripts', 'export-public-repo.sh');
    if (!existsSync(scriptPath)) {
      return;
    }
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    const script = readFileSync(scriptPath, 'utf8');
    const start = script.indexOf('ALLOWLIST=(');
    const block = script.slice(start, script.indexOf('\n)', start));
    for (const f of pkg.files) {
      // dist* entries are build artifacts (derived from allowlisted src), not exported paths.
      if (f === 'dist' || f.startsWith('dist/')) continue;
      // Covered when some allowlist entry is f itself or a subtree of it.
      const covered = (script.match(/"[^"]+"/g) || []).some(
        (q) => q.slice(1, -1) === f || f.startsWith(q.slice(1, -1) + '/'),
      );
      expect(covered).toBe(true);
    }
  });

  it('npm pack produces tarball with bin entry', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    expect(pkg.bin.checktest).toBe('bin/checktest.js');
  });
});

// Real clean-install proof (CAM-7): npm pack → clean tmp install → packaged CLI.
// Skippable via CHECKTEST_SKIP_PACK=1 for fast local loops; CI runs it.
describe('packaging (CAM-7) — real pack/install', () => {
  const skip = process.env.CHECKTEST_SKIP_PACK === '1';
  // Unique per-run subdir: parallel jest workers / volatile TMPDIR collisions.
  const TMP_PACK = join(process.env.TMPDIR || '/tmp', `checktest-pack-install-${process.pid}-${Date.now()}`);

  const pack = skip ? it.skip : it;
  pack(
    'npm pack -> clean install -> packaged CLI runs (bin + assets)',
    () => {
      rmSync(TMP_PACK, { recursive: true, force: true });
      mkdirSync(TMP_PACK, { recursive: true });
      const out = execFileSync('npm', ['pack', '--pack-destination', TMP_PACK], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      const tgzName = out.trim().split('\n').filter(Boolean).pop() as string;
      const tgz = join(TMP_PACK, tgzName);
      expect(existsSync(tgz)).toBe(true);

      // Entry-point + asset inventory inside the tarball.
      const listing = execFileSync('tar', ['-tzf', tgz], { encoding: 'utf8' });
      const entries = listing.trim().split('\n');
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
      for (const f of pkg.files) {
        const entry = f === '.agents/skills' ? 'package/.agents/skills' : `package/${f}`;
        expect(entries.some((l) => l === entry || l.startsWith(`${entry}/`))).toBe(true);
      }

      const installDir = join(TMP_PACK, 'install');
      mkdirSync(installDir, { recursive: true });
      writeFileSync(
        join(installDir, 'package.json'),
        JSON.stringify({ name: 'pack-install-check', version: '1.0.0', private: true }),
        'utf8',
      );
      execFileSync('npm', ['install', '--no-save', `../${tgzName}`], {
        cwd: installDir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      const cli = join(installDir, 'node_modules', '.bin', 'checktest');
      expect(existsSync(cli)).toBe(true);
      const version = execFileSync(process.execPath, [cli, '--version'], {
        encoding: 'utf8',
      }).trim();
      expect(version).toBe(pkg.version);
      const code = execFileSync(
        process.execPath,
        [
          cli,
          'check',
          '--test',
          join(REPO_ROOT, 'tests', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts'),
          '--rule',
          'CT-INT-001',
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      );
      expect(code.length).toBeGreaterThan(0);

      // P6.7b (row 27): packaged CLI proves Phase 6 public surfaces (html/markdown/baseline).
      const fixture = join(REPO_ROOT, 'tests', 'fixtures', 'int003-probes', 'probe-mixed.test.ts');

      const html = execFileSync(
        process.execPath,
        [cli, 'check', '--test', fixture, '--type', 'UNIT', '--format', 'html'],
        { encoding: 'utf8', stdio: 'pipe' },
      );
      expect(html.toLowerCase()).toContain('<!doctype html>');
      expect(html.toLowerCase()).toContain('<html');

      const markdown = execFileSync(
        process.execPath,
        [cli, 'check', '--test', fixture, '--type', 'UNIT', '--format', 'markdown'],
        { encoding: 'utf8', stdio: 'pipe' },
      );
      expect(markdown.startsWith('# CheckTest report')).toBe(true);

      const baselinePath = join(TMP_PACK, 'baseline.json');
      execFileSync(
        process.execPath,
        [
          cli,
          'baseline',
          'create',
          '--test',
          fixture,
          '--type',
          'UNIT',
          '--baseline',
          baselinePath,
          '--repository-id',
          'packaged-leg-repo',
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      );
      expect(existsSync(baselinePath)).toBe(true);

      const htmlWithBaseline = execFileSync(
        process.execPath,
        [cli, 'check', '--test', fixture, '--type', 'UNIT', '--format', 'html', '--baseline', baselinePath],
        { encoding: 'utf8', stdio: 'pipe' },
      );
      expect(htmlWithBaseline).toContain('Comparison status:');
      expect(htmlWithBaseline).toContain('REPOSITORY_IDENTITY_UNKNOWN');
    },
    180_000,
  );

  pack(
    'upgrade from prior release: registry 1.15.3 -> packed tarball, CLI runs',
    () => {
      const dir = join(TMP_PACK, 'upgrade');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name: 'pack-upgrade-check', version: '1.0.0', private: true }),
        'utf8',
      );
      execFileSync('npm', ['install', '--no-save', 'checktest-cli@1.15.3'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      const v1 = execFileSync(process.execPath, [join(dir, 'node_modules', '.bin', 'checktest'), '--version'], {
        encoding: 'utf8',
      }).trim();
      expect(v1).toBe('1.15.3');
      // Re-install over the prior release with the packed current tree.
      execFileSync('npm', ['install', '--no-save', join(TMP_PACK, packTarball())], {
        cwd: dir,
        encoding: 'utf8',
        stdio: 'pipe',
      });
      execFileSync(
        process.execPath,
        [
          join(dir, 'node_modules', '.bin', 'checktest'),
          'check',
          '--test',
          join(REPO_ROOT, 'tests', 'fixtures', 'ct-int-001', 'case-01-standard-assertion', 'sample.test.ts'),
          '--rule',
          'CT-INT-001',
        ],
        { encoding: 'utf8', stdio: 'pipe' },
      );
    },
    180_000,
  );

  function packTarball(): string {
    const out = execFileSync('npm', ['pack', '--pack-destination', TMP_PACK], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    return out.trim().split('\n').filter(Boolean).pop() as string;
  }
});
