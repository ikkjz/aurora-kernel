import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import updateModule from '../js/update.js';

const { parseVersion, compareVersions, isAllowedDownloadUrl, createUpdateService, API_URL, DOWNLOAD_URL } = updateModule;

function fakeStorage() {
  const values = new Map();
  return {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key),
    dump: () => Object.fromEntries(values)
  };
}

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

function harness(options = {}) {
  const storage = fakeStorage();
  let clock = 1_000_000;
  let calls = 0;
  let payload = { tag_name: 'v1.4.0', prerelease: false, draft: false, html_url: 'https://evil.example/installer' };
  let status = 200;
  let failure = null;
  const fetchImpl = async (url, init) => {
    calls++;
    if (options.onFetch) {
      const overridden = options.onFetch(url, init);
      if (overridden && typeof overridden.then === 'function') return overridden;
    }
    if (failure) throw failure;
    return response(payload, status);
  };
  const service = createUpdateService({
    localVersion: options.localVersion || '1.3.0',
    fetch: fetchImpl,
    storage,
    now: () => clock,
    autoTtl: options.autoTtl,
    manualCooldown: options.manualCooldown,
    timeout: options.timeout,
    endpoint: options.endpoint
  });
  return {
    service, storage, fetchImpl,
    calls: () => calls,
    setClock: value => { clock = value; },
    advance: value => { clock += value; },
    setPayload: value => { payload = value; },
    setStatus: value => { status = value; },
    fail: value => { failure = value; }
  };
}

test('SemVer parses stable, prerelease, build metadata, and v prefix', () => {
  assert.equal(parseVersion('v1.2.3').version, '1.2.3');
  assert.deepEqual(parseVersion('1.2.3-beta.2+build.7').prerelease, ['beta', '2']);
  assert.deepEqual(parseVersion('1.2.3+build.7').build, ['build', '7']);
  assert.equal(parseVersion('  v0.0.0  ').version, '0.0.0');
});

test('SemVer rejects invalid versions and numeric prerelease leading zeroes', () => {
  for (const value of [null, 1, '', '1.2', 'v1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.2.3-01', '1.2.3-', '1.2.3+', 'vv1.2.3']) {
    assert.equal(parseVersion(value), null, String(value));
  }
});

test('SemVer precedence includes stable/prerelease ordering and ignores build metadata', () => {
  const order = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 1; i < order.length; i++) assert.ok(compareVersions(order[i], order[i - 1]) > 0, order[i]);
  assert.equal(compareVersions('1.2.3+one', '1.2.3+two'), 0);
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.ok(compareVersions('999999999999999999999.0.0', '100000000000000000000.0.0') > 0);
  assert.ok(compareVersions('1.0.0-999999999999999999999', '1.0.0-100000000000000000000') > 0);
  assert.throws(() => compareVersions('bad', '1.0.0'), /invalid semantic version/);
});

test('browser default path uses global localStorage and fetch without a module shim', async () => {
  const values = new Map();
  const localStorage = {
    getItem: key => values.has(key) ? values.get(key) : null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  let requested;
  const context = {
    localStorage,
    fetch: async (url, init) => {
      requested = { url, init };
      return response({ tag_name: 'v1.4.0', draft: false, prerelease: false });
    },
    AbortController,
    setTimeout,
    clearTimeout
  };
  const source = readFileSync(new URL('../js/update.js', import.meta.url), 'utf8');
  vm.runInNewContext(source, context, { filename: 'js/update.js' });

  assert.equal(typeof context.module, 'undefined');
  assert.equal(typeof context.AuroraUpdate?.createUpdateService, 'function');
  const service = context.AuroraUpdate.createUpdateService({ localVersion: '1.3.0' });
  const result = await service.check();
  assert.equal(result.available, true);
  assert.equal(requested.url, API_URL);
  assert.equal(JSON.parse(values.get('aurora3.update')).version, '1.4.0');
});

test('fixed GitHub URL validation rejects API HTML URLs and other protocols', () => {
  assert.equal(API_URL, 'https://api.github.com/repos/ikkjz/aurora-kernel/releases/latest');
  assert.equal(DOWNLOAD_URL, 'https://github.com/ikkjz/aurora-kernel/releases/latest');
  assert.equal(isAllowedDownloadUrl(DOWNLOAD_URL), true);
  for (const value of ['http://github.com/ikkjz/aurora-kernel/releases/latest', DOWNLOAD_URL + '/extra', 'https://evil.example', 'javascript:alert(1)', null]) {
    assert.equal(isAllowedDownloadUrl(value), false, String(value));
  }
});

test('reports an update and caches the normalized remote version', async () => {
  const h = harness();
  const result = await h.service.check();
  assert.equal(result.available, true);
  assert.equal(result.version, '1.4.0');
  assert.equal(h.service.getCached().version, '1.4.0');
  assert.equal(h.calls(), 1);
});

test('same and older remote releases do not notify', async () => {
  for (const tag of ['v1.3.0', '1.2.9', '1.3.0-rc.1']) {
    const h = harness();
    h.setPayload({ tag_name: tag });
    assert.equal((await h.service.check()).available, false);
  }
});

test('automatic checks use successful cache for 24 hours', async () => {
  const h = harness();
  await h.service.check();
  h.advance(24 * 60 * 60 * 1000 - 1);
  const cached = await h.service.check();
  assert.equal(cached.cached, true);
  assert.equal(cached.available, true);
  assert.equal(h.calls(), 1);
  h.advance(1);
  await h.service.check();
  assert.equal(h.calls(), 2);
});

test('manual checks bypass the 24h cache', async () => {
  const h = harness();
  await h.service.check();
  h.advance(1000);
  const result = await h.service.check({ manual: true });
  assert.equal(result.cached, false);
  assert.equal(h.calls(), 2);
});

test('manual checks enforce a 60 second cooldown', async () => {
  const h = harness();
  await h.service.check({ manual: true });
  h.advance(59_999);
  const throttled = await h.service.check({ manual: true });
  assert.equal(throttled.throttled, true);
  assert.equal(throttled.retryAfter, 1);
  assert.equal(h.calls(), 1);
  h.advance(1);
  await h.service.check({ manual: true });
  assert.equal(h.calls(), 2);
});

test('concurrent checks share one in-flight request', async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ onFetch: () => gate.then(() => response({ tag_name: 'v1.4.0' })) });
  const first = h.service.check();
  const second = h.service.check();
  assert.equal(first, second);
  release();
  await Promise.all([first, second]);
  assert.equal(h.calls(), 1);
});

test('404, 403, 429, network errors, and malformed JSON reject without changing cache', async () => {
  for (const status of [404, 403, 429]) {
    const h = harness();
    await h.service.check();
    const before = JSON.stringify(h.storage.dump());
    h.setStatus(status);
    h.advance(24 * 60 * 60 * 1000);
    await assert.rejects(h.service.check(), error => error.code === 'http_' + status);
    assert.equal(JSON.stringify(h.storage.dump()), before);
  }
  const network = harness();
  await network.service.check();
  const before = JSON.stringify(network.storage.dump());
  network.fail(new TypeError('offline'));
  network.advance(24 * 60 * 60 * 1000);
  await assert.rejects(network.service.check(), error => error.code === 'network');
  assert.equal(JSON.stringify(network.storage.dump()), before);

  const storage = fakeStorage();
  const service = createUpdateService({ localVersion: '1.3.0', storage, fetch: async () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } }) });
  await assert.rejects(service.check(), error => error.code === 'invalid_json');
  assert.equal(storage.dump()[ 'aurora3.update' ], undefined);
});

test('invalid payloads and draft/prerelease releases preserve the last successful cache', async () => {
  for (const payload of [{ tag_name: 'not-a-version' }, { tag_name: 'v9.0.0', draft: true }, { tag_name: 'v9.0.0', prerelease: true }]) {
    const h = harness();
    await h.service.check();
    const before = JSON.stringify(h.service.getCached());
    h.setPayload(payload);
    h.advance(24 * 60 * 60 * 1000);
    if (payload.draft || payload.prerelease) {
      const result = await h.service.check();
      assert.equal(result.ignored, true);
      assert.equal(result.available, false);
    } else {
      await assert.rejects(h.service.check(), error => error.code === 'invalid_version');
    }
    assert.equal(JSON.stringify(h.service.getCached()), before);
  }
});

test('timeout rejects and preserves cache', async () => {
  const h = harness({ onFetch: () => new Promise(() => {}), timeout: 5 });
  await assert.rejects(h.service.check(), error => error.code === 'timeout');
  assert.equal(h.service.getCached(), null);
});

test('notification deduplication is per remote version and survives service recreation', async () => {
  const h = harness();
  await h.service.check();
  assert.equal(h.service.wasNotified('1.4.0'), false);
  assert.equal(h.service.markNotified('v1.4.0'), true);
  assert.equal(h.service.wasNotified('1.4.0'), true);
  assert.equal(h.service.wasNotified('1.5.0'), false);
  const recreated = createUpdateService({ localVersion: '1.3.0', storage: h.storage, fetch: h.fetchImpl, now: () => 2_000_000 });
  assert.equal(recreated.wasNotified('1.4.0'), true);
  h.setPayload({ tag_name: 'v1.5.0' });
  h.advance(24 * 60 * 60 * 1000);
  await h.service.check();
  assert.equal(h.service.wasNotified('1.4.0'), true);
  assert.equal(h.service.wasNotified('1.5.0'), false);
  assert.equal(h.service.markNotified('1.5.0'), true);
  assert.equal(h.service.wasNotified('1.5.0'), true);
});

test('request uses only the fixed latest endpoint and GitHub JSON headers', async () => {
  let seen;
  const h = harness({ endpoint: 'https://evil.example/latest', onFetch: (url, init) => { seen = { url, init }; } });
  await h.service.check();
  assert.equal(seen.url, API_URL);
  assert.equal(seen.init.headers.Accept, 'application/vnd.github+json');
  assert.equal(seen.init.cache, 'no-store');
});
