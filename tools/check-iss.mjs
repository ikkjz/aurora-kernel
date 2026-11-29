import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const iss = readFileSync(resolve(root, 'installer/Aurora.iss'), 'utf8');
const required = [
  '[Setup]', 'PrivilegesRequired=lowest', 'DefaultDirName={localappdata}\\Programs\\Aurora',
  'ArchitecturesAllowed=x64compatible', 'OutputBaseFilename=Aurora-Setup-{#MyVersion}-x64',
  'Source: "..\\dist\\windows-x64\\*"', 'Aurora.exe', 'UninstallDisplayIcon=',
  'MicrosoftEdgeWebview2Setup.exe', 'InitializeSetup', 'desktopicon', 'uninstallexe'
];
for (const token of required) if (!iss.includes(token)) throw new Error('installer missing: ' + token);
if (!existsSync(resolve(root, 'winapp/Assets/Aurora.ico'))) throw new Error('missing installer icon');
if (!existsSync(resolve(root, 'index.html'))) throw new Error('missing web entry');
console.log('installer/Aurora.iss: static checks passed (' + required.length + ' requirements)');
