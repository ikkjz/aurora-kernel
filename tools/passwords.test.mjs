import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = {
  getItem: key => (store.has(key) ? store.get(key) : null),
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => { store.delete(key); }
};

const module = await import('../js/passwords.js');
const passwords = module.default || globalThis.AuroraPasswords;

test('normalizeOrigin only accepts http(s) origins', () => {
  assert.equal(passwords.normalizeOrigin('https://example.com/login?q=1'), 'https://example.com');
  assert.equal(passwords.normalizeOrigin('http://example.com:8080/a'), 'http://example.com:8080');
  assert.equal(passwords.normalizeOrigin('aurora://start/index.html'), '');
  assert.equal(passwords.normalizeOrigin('file:///tmp/index.html'), '');
  assert.equal(passwords.normalizeOrigin('not a url'), '');
});

test('generatePassword keeps the requested length and charset', () => {
  const generated = passwords.generatePassword(24);
  assert.equal(generated.length, 24);
  assert.match(generated, /^[A-Za-z0-9!@#$%^&*]+$/);
  assert.notEqual(passwords.generatePassword(24), generated);
});

test('device vault auto-creates a local key and auto-unlocks', async () => {
  const vault = passwords.vault;
  assert.equal(vault.hasVault(), false);
  await vault.createDevice();
  assert.equal(vault.isUnlocked(), true);
  assert.equal(vault.isDeviceVault(), true);

  await vault.add({
    name: 'Device',
    origin: 'https://device.example/login',
    username: 'local-user',
    password: 'device-secret'
  });
  const stored = store.get('aurora3.vault');
  assert.match(stored, /"mode":"device"/);
  assert.ok(!stored.includes('device-secret'));

  vault.lock();
  assert.equal(vault.isUnlocked(), false);
  assert.equal(await passwords.ensureUnlocked(), true);
  assert.equal(vault.entriesFor('https://device.example')[0].password, 'device-secret');

  vault.lock();
  store.delete('aurora3.vault');
  globalThis.__AURORA_VAULT_PAYLOAD__ = null;
  assert.equal(vault.hasVault(), false);
});

test('vault encrypts, locks, unlocks and persists entries', async () => {
  const vault = passwords.vault;
  assert.equal(vault.hasVault(), false);
  await vault.create('correct horse battery staple');
  assert.equal(vault.isUnlocked(), true);

  const entry = await vault.add({
    name: 'Example',
    origin: 'https://example.com/login',
    username: 'me@example.com',
    password: 's3cret-value'
  });
  assert.equal(vault.entriesFor('https://example.com').length, 1);
  assert.equal(vault.find('https://example.com', 'me@example.com').id, entry.id);

  const stored = store.get('aurora3.vault');
  assert.match(stored, /"ciphertext"|"data"/);
  assert.ok(!stored.includes('s3cret-value'));

  vault.lock();
  assert.equal(vault.isUnlocked(), false);
  await assert.rejects(() => vault.unlock('wrong master'), /invalid-master/);
  await vault.unlock('correct horse battery staple');
  assert.equal(vault.entriesFor('https://example.com')[0].password, 's3cret-value');

  await vault.update(entry.id, { password: 'updated-value' });
  assert.equal(vault.find('https://example.com', 'me@example.com').password, 'updated-value');
  await vault.remove(entry.id);
  assert.equal(vault.list().length, 0);
  vault.lock();
  assert.equal(vault.hasVault(), true);
});