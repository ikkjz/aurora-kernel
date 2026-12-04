import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const text = readFileSync(resolve(root, 'changelog/changelog.md'), 'utf8').replace(/\r\n/g, '\n');
const heading = text.match(/^##\s+.*$/m);
if (!heading) throw new Error('CHANGELOG: missing first version heading');
const match = heading[0].match(/^##\s+\[([^\]]+)\]\s+-\s+\d{4}-\d{2}-\d{2}\s*$/);
if (!match) throw new Error('CHANGELOG: first version heading must be ## [x.y.z] - YYYY-MM-DD');
const version = match[1].trim();
if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('CHANGELOG: invalid version ' + version);
const bodyStart = heading.index + heading[0].length;
const rest = text.slice(bodyStart).replace(/^\n+/, '');
const next = rest.search(/^##\s+/m);
const notes = (next < 0 ? rest : rest.slice(0, next)).trim();
const command = process.argv[2];
if (command === 'version') process.stdout.write(version + '\n');
else if (command === 'notes') {
  if (!notes) throw new Error('CHANGELOG: release notes are empty');
  process.stdout.write(notes + '\n');
} else {
  throw new Error('Usage: node tools/changelog.mjs version|notes');
}
if (command === 'version' && !notes) throw new Error('CHANGELOG: release notes are empty');
