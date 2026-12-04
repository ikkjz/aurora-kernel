import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import updateModule from '../js/update.js';
const { parseVersion } = updateModule;

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function readChangelogVersion(rootDir = root) {
  const text = readFileSync(resolve(rootDir, 'changelog/changelog.md'), 'utf8');
  const heading = text.match(/^##\s+\[([^\]]+)\]\s+-\s+\d{4}-\d{2}-\d{2}\s*$/m);
  if (!heading) throw new Error('CHANGELOG first section has no valid version heading');
  const parsed = parseVersion(heading[1]);
  if (!parsed) throw new Error('CHANGELOG first section has an invalid semantic version: ' + heading[1]);
  return parsed.version;
}

function readPlistVersion(text, key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = text.match(new RegExp('<key>' + escaped + '<\\/key>\\s*<string>([^<]+)<\\/string>'));
  if (!match) throw new Error('plist missing ' + key);
  return match[1].trim();
}

function replacePlistVersion(text, key, value) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('(<key>' + escaped + '<\\/key>\\s*<string>)[^<]+(<\\/string>)');
  if (!pattern.test(text)) throw new Error('plist missing ' + key);
  return text.replace(pattern, function (_, before, after) { return before + value + after; });
}

function readProjectVersion(text) {
  const match = text.match(/<Version>([^<]+)<\/Version>/);
  return match ? match[1].trim() : null;
}

function replaceProjectVersion(text, value) {
  if (/<Version>[^<]+<\/Version>/.test(text)) return text.replace(/<Version>[^<]+<\/Version>/, '<Version>' + value + '</Version>');
  if (!/<AssemblyName>[^<]+<\/AssemblyName>/.test(text)) throw new Error('csproj missing AssemblyName');
  return text.replace(/(<AssemblyName>[^<]+<\/AssemblyName>)/, '$1\n    <Version>' + value + '</Version>');
}

function replaceWebVersion(text, value) {
  const pattern = /window\.__AURORA_APP_VERSION__\s*=\s*(['"])[^'"]*\1\s*;/;
  if (!pattern.test(text)) throw new Error('js/version.js missing version assignment');
  return text.replace(pattern, "window.__AURORA_APP_VERSION__ = '" + value + "';");
}

function readIssVersion(text) {
  const match = text.match(/#define\s+MyVersion\s+"([^"]+)"/);
  return match ? match[1].trim() : null;
}

function replaceIssVersion(text, value) {
  if (!/#define\s+MyVersion\s+"[^"]+"/.test(text)) throw new Error('installer/Aurora.iss missing MyVersion');
  return text.replace(/(#define\s+MyVersion\s+")[^"]+(")/, '$1' + value + '$2');
}

const files = [
  'js/version.js',
  'winapp/Aurora.Windows.csproj',
  'macapp/Info.plist',
  'iosapp/Info.plist',
  'installer/Aurora.iss'
];

export function checkVersions(rootDir = root) {
  const expected = readChangelogVersion(rootDir);
  const numeric = parseVersion(expected);
  const build = numeric.major + '.' + numeric.minor + '.' + numeric.patch;
  const web = readFileSync(resolve(rootDir, files[0]), 'utf8');
  const project = readFileSync(resolve(rootDir, files[1]), 'utf8');
  const mac = readFileSync(resolve(rootDir, files[2]), 'utf8');
  const ios = readFileSync(resolve(rootDir, files[3]), 'utf8');
  const iss = readFileSync(resolve(rootDir, files[4]), 'utf8');
  const actual = {
    'js/version.js': (web.match(/window\.__AURORA_APP_VERSION__\s*=\s*(['"])([^'"]+)\1/) || [])[2],
    'winapp/Aurora.Windows.csproj': readProjectVersion(project),
    'macapp/Info.plist short': readPlistVersion(mac, 'CFBundleShortVersionString'),
    'macapp/Info.plist build': readPlistVersion(mac, 'CFBundleVersion'),
    'iosapp/Info.plist short': readPlistVersion(ios, 'CFBundleShortVersionString'),
    'iosapp/Info.plist build': readPlistVersion(ios, 'CFBundleVersion'),
    'installer/Aurora.iss': readIssVersion(iss)
  };
  const mismatches = [];
  for (const [name, value] of Object.entries(actual)) {
    const wanted = name.endsWith('build') ? build : expected;
    if (value !== wanted) mismatches.push(name + ': expected ' + wanted + ', got ' + value);
  }
  if (mismatches.length) throw new Error('version mismatch:\n' + mismatches.join('\n'));
  return { version: expected, build: build, sources: actual };
}

export function writeVersions(rootDir = root) {
  const version = readChangelogVersion(rootDir);
  const parsed = parseVersion(version);
  const build = parsed.major + '.' + parsed.minor + '.' + parsed.patch;
  const webPath = resolve(rootDir, files[0]);
  const projectPath = resolve(rootDir, files[1]);
  const macPath = resolve(rootDir, files[2]);
  const iosPath = resolve(rootDir, files[3]);
  const issPath = resolve(rootDir, files[4]);
  writeFileSync(webPath, replaceWebVersion(readFileSync(webPath, 'utf8'), version));
  writeFileSync(projectPath, replaceProjectVersion(readFileSync(projectPath, 'utf8'), version));
  let mac = replacePlistVersion(readFileSync(macPath, 'utf8'), 'CFBundleShortVersionString', version);
  mac = replacePlistVersion(mac, 'CFBundleVersion', build);
  writeFileSync(macPath, mac);
  let ios = replacePlistVersion(readFileSync(iosPath, 'utf8'), 'CFBundleShortVersionString', version);
  ios = replacePlistVersion(ios, 'CFBundleVersion', build);
  writeFileSync(iosPath, ios);
  writeFileSync(issPath, replaceIssVersion(readFileSync(issPath, 'utf8'), version));
  return checkVersions(rootDir);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--check' && arg !== '--write') || (args.includes('--check') && args.includes('--write'))) {
    console.error('usage: node tools/version.mjs [--check | --write]');
    process.exitCode = 1;
  } else {
    try {
      const result = args.includes('--write') ? writeVersions() : checkVersions();
      console.log('version sources match changelog/changelog.md ' + result.version + ' (build ' + result.build + ')');
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}
