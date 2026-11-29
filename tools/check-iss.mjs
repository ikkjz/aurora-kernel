import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const installerDir = resolve(root, 'installer');
const iss = readFileSync(resolve(installerDir, 'Aurora.iss'), 'utf8');
const required = [
  '[Setup]', 'PrivilegesRequired=lowest', 'DefaultDirName={localappdata}\\Programs\\Aurora',
  'ArchitecturesAllowed=x64compatible', 'OutputBaseFilename=Aurora-Setup-{#MyVersion}-x64',
  'Source: "..\\dist\\windows-x64\\*"', 'Aurora.exe', 'UninstallDisplayIcon=',
  'MicrosoftEdgeWebview2Setup.exe', 'InitializeSetup', 'desktopicon', 'uninstallexe'
];
for (const token of required) if (!iss.includes(token)) throw new Error('installer missing: ' + token);
if (!existsSync(resolve(root, 'winapp/Assets/Aurora.ico'))) throw new Error('missing installer icon');
if (!existsSync(resolve(root, 'index.html'))) throw new Error('missing web entry');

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
const normalizedLanguage = languageText.replace(/\r\n/g, '\n');
const languageHash = createHash('sha256').update(normalizedLanguage, 'utf8').digest('hex');
const expectedLanguageHash = 'bf0751fa176569c6faa2f6e17ed2734617bef325d5cc06eae030fdd0258ee778';
check(languageHash === expectedLanguageHash,
  'installer language file hash mismatch: expected ' + expectedLanguageHash + ', got ' + languageHash);
check(existsSync(resolve(installerDir, 'languages/LICENSE-ChineseSimplified.txt')),
  'missing installer language license: languages\\LICENSE-ChineseSimplified.txt');

console.log('installer/Aurora.iss: static checks passed (' + requirementCount + ' requirements)');
