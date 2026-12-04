import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { checkVersions, writeVersions, readChangelogVersion } from './version.mjs';

const root = resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'aurora-version-'));
  for (const path of ['js', 'winapp', 'macapp', 'iosapp', 'tools', 'changelog', 'installer']) mkdirSync(join(dir, path), { recursive: true });
  for (const path of ['js/version.js', 'winapp/Aurora.Windows.csproj', 'macapp/Info.plist', 'iosapp/Info.plist', 'tools/changelog.mjs', 'installer/Aurora.iss']) {
    copyFileSync(join(root, path), join(dir, path));
  }
  writeFileSync(join(dir, 'changelog/changelog.md'), '# Changelog\n\n## [1.3.0] - 2026-11-29\n\n## [1.2.0] - 2026-11-28\n');
  return dir;
}

const repoVersion = readChangelogVersion(root);

test('web version fallback preserves a native injected version', () => {
  const source = readFileSync(join(root, 'js/version.js'), 'utf8');
  const native = { __AURORA_APP_VERSION__: '9.8.7-beta.1' };
  runInNewContext(source, { window: native });
  assert.equal(native.__AURORA_APP_VERSION__, '9.8.7-beta.1');
  const web = {};
  runInNewContext(source, { window: web });
  assert.equal(web.__AURORA_APP_VERSION__, repoVersion);
});

test('repository version sources match the first changelog section', () => {
  const result = checkVersions(root);
  assert.equal(result.version, repoVersion);
  assert.equal(result.build, repoVersion.split(/[-+]/, 1)[0]);
});

test('readChangelogVersion uses the first section only', () => {
  const dir = fixture();
  try {
    assert.equal(readChangelogVersion(dir), '1.3.0');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('changelog CLI preserves legal SemVer build metadata', () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, 'changelog/changelog.md'), '# Changelog\n\n## [2.0.0-beta.1+build.9] - 2026-11-29\n\nRelease notes.\n');
    const result = spawnSync(process.execPath, [join(dir, 'tools/changelog.mjs'), 'version'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), '2.0.0-beta.1+build.9');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--write synchronizes prerelease marketing and numeric build versions', () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, 'changelog/changelog.md'), '# Changelog\n\n## [2.0.0-beta.1+build.9] - 2026-11-29\n');
    const result = writeVersions(dir);
    assert.equal(result.version, '2.0.0-beta.1+build.9');
    assert.equal(result.build, '2.0.0');
    assert.match(readFileSync(join(dir, 'js/version.js'), 'utf8'), /2\.0\.0-beta\.1\+build\.9/);
    assert.match(readFileSync(join(dir, 'winapp/Aurora.Windows.csproj'), 'utf8'), /<Version>2\.0\.0-beta\.1\+build\.9<\/Version>/);
    assert.match(readFileSync(join(dir, 'macapp/Info.plist'), 'utf8'), /<key>CFBundleShortVersionString<\/key>\s*<string>2\.0\.0-beta\.1\+build\.9<\/string>/);
    assert.match(readFileSync(join(dir, 'iosapp/Info.plist'), 'utf8'), /<key>CFBundleVersion<\/key>\s*<string>2\.0\.0<\/string>/);
    assert.match(readFileSync(join(dir, 'installer/Aurora.iss'), 'utf8'), /#define MyVersion "2\.0\.0-beta\.1\+build\.9"/);
    assert.doesNotThrow(() => checkVersions(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--check reports mismatched version sources', () => {
  const dir = fixture();
  try {
    writeFileSync(join(dir, 'js/version.js'), "window.__AURORA_APP_VERSION__ = '1.2.0';\n");
    assert.throws(() => checkVersions(dir), /js\/version\.js: expected 1\.3\.0, got 1\.2\.0/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
