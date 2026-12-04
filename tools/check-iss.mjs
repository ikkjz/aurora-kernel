import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { readChangelogVersion } from './version.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installerDir = resolve(root, 'installer');
const issPath = resolve(installerDir, 'Aurora.iss');
const iss = readFileSync(issPath, 'utf8');
const expectedVersion = readChangelogVersion(root).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const required = [
  '[Setup]', 'PrivilegesRequired=lowest', 'DefaultDirName={localappdata}\\Programs\\Aurora',
  'ArchitecturesAllowed=x64compatible', 'OutputBaseFilename=Aurora-Setup-{#MyVersion}-x64',
  'Source: "..\\dist\\windows-x64\\*"', 'Aurora.exe', 'UninstallDisplayIcon=',
  'MicrosoftEdgeWebview2Setup.exe', 'InitializeSetup', 'desktopicon', 'uninstallexe',
  'WizardSmallImageFile=..\\assets\\aurora-logo.png',
  'WizardImageFile=..\\assets\\aurora-wizard.png', 'WizardImageBackColor=#10142F',
  'Source: "..\\installer\\languages\\LICENSE-ChineseSimplified.txt"; DestDir: "{app}\\licenses"'
];
for (const token of required) {
  if (!iss.includes(token)) throw new Error('installer missing: ' + token);
}

let requirementCount = required.length;
function check(condition, message) {
  if (!condition) throw new Error(message);
  requirementCount += 1;
}

function getSectionLines(text, sectionName) {
  const lines = text.split(/\r?\n/);
  const sectionLines = [];
  let inSection = false;
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/);
    if (header) {
      if (inSection) break;
      inSection = header[1].toLowerCase() === sectionName.toLowerCase();
      continue;
    }
    if (inSection) sectionLines.push(line);
  }
  return sectionLines;
}

function readPng(relativePath) {
  const path = resolve(root, relativePath);
  check(existsSync(path), 'missing installer image: ' + relativePath);
  const data = readFileSync(path);
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  check(data.subarray(0, 8).equals(signature), 'invalid PNG signature: ' + relativePath);
  check(data.toString('ascii', 12, 16) === 'IHDR', 'missing PNG IHDR: ' + relativePath);
  return {
    width: data.readUInt32BE(16),
    height: data.readUInt32BE(20),
    bitDepth: data[24],
    colorType: data[25]
  };
}

function normalizedHash(path) {
  return createHash('sha256')
    .update(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), 'utf8')
    .digest('hex');
}

check(new RegExp('#define\\s+MyVersion\\s+"' + expectedVersion + '"').test(iss),
  'installer default AppVersion must match changelog/changelog.md');
check(/RegQueryStringValue/.test(iss), 'WebView2 detection must read the string pv value');
check(!/RegQueryDWordValue/.test(iss), 'WebView2 pv is REG_SZ; do not use RegQueryDWordValue');
check(/Flags:\s*dontcopy/i.test(iss), 'WebView2 bootstrapper must use the dontcopy flag');
check(/ExtractTemporaryFile\('MicrosoftEdgeWebview2Setup\.exe'\)/.test(iss),
  'WebView2 bootstrapper must be extracted before InitializeSetup uses it');
check(/dist\\webview2\\MicrosoftEdgeWebview2Setup\.exe/.test(iss),
  'WebView2 bootstrapper must come from dist/webview2');
check(/Excludes:\s*"MicrosoftEdgeWebview2Setup\.exe"/i.test(iss),
  'WebView2 bootstrapper must not be installed into the application directory');
check(/^\s*WizardStyle\s*=\s*modern\s*$/im.test(iss), 'installer must use WizardStyle=modern');
check(existsSync(resolve(root, 'winapp/Assets/Aurora.ico')), 'missing installer icon');
check(existsSync(resolve(root, 'index.html')), 'missing web entry');
check(/^SetupIconFile\s*=\s*\.\.\\winapp\\Assets\\Aurora\.ico\s*$/im.test(iss),
  'SetupIconFile must reference winapp/Assets/Aurora.ico');
check(/^UninstallDisplayIcon\s*=\s*\{app\}\\Aurora\.ico\s*$/im.test(iss),
  'UninstallDisplayIcon must reference the packaged Aurora.ico');

const wizard = readPng('assets/aurora-wizard.png');
check(wizard.colorType === 6, 'WizardImageFile must be an RGBA PNG');
check(wizard.width > 0 && wizard.height > 0, 'WizardImageFile has invalid dimensions');
const ratio = wizard.width / wizard.height;
check(Math.abs(ratio - 164 / 314) < 0.002,
  'WizardImageFile must preserve the 164:314 portrait ratio, got ' + wizard.width + 'x' + wizard.height);
const small = readPng('assets/aurora-logo.png');
check(small.colorType === 6, 'WizardSmallImageFile must be an RGBA PNG');
check(small.width > 0 && small.height > 0, 'WizardSmallImageFile has invalid dimensions');
check(!/Aurora-Setup\.template\.ps1|build-setup\.ps1|Aurora-Setup\.ps1|ps2exe|portable\.zip/i.test(iss),
  'active installer must not reference the deprecated PowerShell installer');

const languageEntries = [];
for (const rawLine of getSectionLines(iss, 'Languages')) {
  const line = rawLine.replace(/^\s*;.*$/, '').trim();
  if (!line) continue;
  const name = line.match(/^\s*Name\s*:\s*(?:"([^"]+)"|([^;\s]+))/i);
  const messagesFile = line.match(/\bMessagesFile\s*:\s*(?:"([^"]+)"|([^;\s]+))/i);
  check(name && messagesFile, 'invalid [Languages] entry: ' + rawLine.trim());
  languageEntries.push({
    name: (name[1] || name[2]).toLowerCase(),
    messagesFile: messagesFile[1] || messagesFile[2]
  });
}
check(languageEntries.length > 0, 'installer has no [Languages] entries');

const chineseEntries = languageEntries.filter(entry => entry.name === 'chinesesimplified');
check(chineseEntries.length === 1, 'installer must contain exactly one chinesesimplified language entry');
const chineseEntry = chineseEntries[0];
const chineseRef = chineseEntry.messagesFile.replace(/\//g, '\\');
check(chineseRef.toLowerCase() !== 'compiler:languages\\chinesesimplified.isl',
  'Simplified Chinese must not use compiler:Languages\\ChineseSimplified.isl; bundle the language file instead');
check(!/^compiler:/i.test(chineseRef), 'Simplified Chinese MessagesFile must be repository-local');
check(chineseRef.toLowerCase() === 'languages\\chinesesimplified.isl',
  'Simplified Chinese MessagesFile must be languages\\ChineseSimplified.isl');

const languagePath = resolve(installerDir, chineseRef.replace(/\\/g, '/'));
check(existsSync(languagePath), 'missing installer language file: ' + chineseRef);
const languageText = readFileSync(languagePath, 'utf8');
for (const section of ['[LangOptions]', '[Messages]', '[CustomMessages]']) {
  check(languageText.includes(section), 'installer language file missing ' + section + ': ' + chineseRef);
}
const expectedLanguageHash = 'bf0751fa176569c6faa2f6e17ed2734617bef325d5cc06eae030fdd0258ee778';
check(normalizedHash(languagePath) === expectedLanguageHash,
  'installer language file hash mismatch: expected ' + expectedLanguageHash);

const licensePath = resolve(installerDir, 'languages/LICENSE-ChineseSimplified.txt');
check(existsSync(licensePath), 'missing installer language license');
const expectedLicenseHash = '02f0dd3b98833040147d01daf91243c24392a33ddced674152220b5216782c6a';
check(normalizedHash(licensePath) === expectedLicenseHash,
  'installer license hash mismatch: expected ' + expectedLicenseHash);
const licenseEntries = getSectionLines(iss, 'Files').filter(line =>
  /^\s*Source\s*:\s*"\.\.\\installer\\languages\\LICENSE-ChineseSimplified\.txt"\s*;/i.test(line) &&
  /DestDir\s*:\s*"\{app\}\\licenses"/i.test(line));
check(licenseEntries.length === 1, '[Files] must package the MIT license into {app}\\licenses exactly once');

check(existsSync(resolve(installerDir, 'legacy/Aurora-Setup.template.ps1')),
  'missing archived legacy installer template');
check(existsSync(resolve(installerDir, 'legacy/build-setup.ps1')),
  'missing archived legacy installer build script');
for (const legacy of ['Aurora-Setup.template.ps1', 'build-setup.ps1']) {
  const text = readFileSync(resolve(installerDir, 'legacy', legacy), 'utf8');
  check(/^#\s*DEPRECATED/im.test(text), 'legacy installer file must start with a deprecation notice: ' + legacy);
}

console.log('installer/Aurora.iss: static checks passed (' + requirementCount + ' requirements)');
