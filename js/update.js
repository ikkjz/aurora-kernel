/*
 * Aurora 更新检测：浏览器与 Node 单测共用同一份实现。
 * 只访问 GitHub latest Release 固定端点；下载地址同样固定，绝不采用 API 返回值。
 */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AuroraUpdate = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const API_URL = 'https://api.github.com/repos/ikkjz/aurora-kernel/releases/latest';
  const DOWNLOAD_URL = 'https://github.com/ikkjz/aurora-kernel/releases/latest';
  const CACHE_KEY = 'aurora3.update';
  const MANUAL_KEY = 'aurora3.updateManualAt';
  const DAY_MS = 24 * 60 * 60 * 1000;
  const COOLDOWN_MS = 60 * 1000;

  const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

  function parseVersion(input) {
    if (typeof input !== 'string') return null;
    const text = input.trim().replace(/^v/, '');
    const match = SEMVER.exec(text);
    if (!match) return null;
    const prerelease = match[4] ? match[4].split('.') : [];
    if (prerelease.some(function (part) { return /^\d+$/.test(part) && part.length > 1 && part[0] === '0'; })) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      prerelease: prerelease,
      core: [match[1], match[2], match[3]],
      build: match[5] ? match[5].split('.') : [],
      version: text
    };
  }

  function compareNumericStrings(left, right) {
    if (left.length !== right.length) return left.length < right.length ? -1 : 1;
    return left < right ? -1 : (left > right ? 1 : 0);
  }

  function compareIdentifiers(left, right) {
    const leftNumeric = /^\d+$/.test(left);
    const rightNumeric = /^\d+$/.test(right);
    if (leftNumeric && rightNumeric) return compareNumericStrings(left, right);
    if (leftNumeric) return -1;
    if (rightNumeric) return 1;
    return left < right ? -1 : (left > right ? 1 : 0);
  }

  function compareVersions(left, right) {
    const a = parseVersion(left), b = parseVersion(right);
    if (!a || !b) throw new Error('invalid semantic version');
    for (let i = 0; i < a.core.length; i++) {
      const compared = compareNumericStrings(a.core[i], b.core[i]);
      if (compared !== 0) return compared;
    }
    if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
    if (a.prerelease.length === 0) return 1;
    if (b.prerelease.length === 0) return -1;
    const length = Math.max(a.prerelease.length, b.prerelease.length);
    for (let i = 0; i < length; i++) {
      if (a.prerelease[i] === undefined) return -1;
      if (b.prerelease[i] === undefined) return 1;
      const compared = compareIdentifiers(a.prerelease[i], b.prerelease[i]);
      if (compared !== 0) return compared;
    }
    return 0;
  }

  function isAllowedDownloadUrl(value) {
    return typeof value === 'string' && value === DOWNLOAD_URL;
  }

  function memoryStorage() {
    const values = Object.create(null);
    return {
      getItem: function (key) { return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null; },
      setItem: function (key, value) { values[key] = String(value); },
      removeItem: function (key) { delete values[key]; }
    };
  }

  function defaultStorage() {
    try {
      if (root.localStorage) return root.localStorage;
    } catch (e) { /* localStorage can be denied */ }
    return memoryStorage();
  }

  function httpError(status) {
    const error = new Error('update check failed with HTTP ' + status);
    error.code = 'http_' + status;
    error.status = status;
    return error;
  }

  function createUpdateService(options) {
    const opts = options || {};
    const fetchImpl = opts.fetch || (typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    const storage = opts.storage || defaultStorage();
    const now = typeof opts.now === 'function' ? opts.now : Date.now;
    const cacheKey = opts.cacheKey || CACHE_KEY;
    const manualKey = opts.manualKey || MANUAL_KEY;
    const autoTtl = typeof opts.autoTtl === 'number' ? opts.autoTtl : DAY_MS;
    const manualCooldown = typeof opts.manualCooldown === 'number' ? opts.manualCooldown : COOLDOWN_MS;
    const timeoutMs = typeof opts.timeout === 'number' ? opts.timeout : 10000;
    const localVersion = parseVersion(opts.localVersion);
    if (!localVersion) throw new Error('invalid local version');
    let inFlight = null;

    function readJSON(key) {
      try {
        const raw = storage.getItem(key);
        if (!raw) return null;
        const value = JSON.parse(raw);
        return value && typeof value === 'object' ? value : null;
      } catch (e) { return null; }
    }

    function writeJSON(key, value) {
      try { storage.setItem(key, JSON.stringify(value)); } catch (e) { /* cache is best-effort */ }
    }

    function validCache(value) {
      return !!(value && parseVersion(value.version) && Number.isFinite(value.checkedAt));
    }

    function getCached() {
      const cached = readJSON(cacheKey);
      return validCache(cached) ? cached : null;
    }

    function cachedResult(cached) {
      if (!cached) return { available: false, localVersion: localVersion.version };
      return {
        available: compareVersions(cached.version, localVersion.version) > 0,
        version: cached.version,
        localVersion: localVersion.version,
        checkedAt: cached.checkedAt,
        cached: true
      };
    }

    function wasNotified(version) {
      const parsed = parseVersion(version);
      const cached = getCached();
      return !!(parsed && cached && parseVersion(cached.notifiedVersion) &&
        compareVersions(cached.notifiedVersion, parsed.version) >= 0);
    }

    function markNotified(version) {
      const parsed = parseVersion(version);
      if (!parsed) return false;
      const cached = getCached();
      if (!cached || compareVersions(cached.version, parsed.version) !== 0) return false;
      if (!wasNotified(version)) {
        cached.notifiedVersion = parsed.version;
        writeJSON(cacheKey, cached);
      }
      return true;
    }

    function getLastManualAt() {
      const value = Number(readJSON(manualKey) && readJSON(manualKey).at);
      return Number.isFinite(value) ? value : 0;
    }

    function requestLatest() {
      if (!fetchImpl) {
        return Promise.reject(Object.assign(new Error('fetch unavailable'), { code: 'network' }));
      }
      let controller = null;
      let timer = null;
      const request = Promise.resolve().then(function () {
        const settings = { headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' };
        if (typeof AbortController !== 'undefined') {
          controller = new AbortController();
          settings.signal = controller.signal;
        }
        return fetchImpl(API_URL, settings);
      }).then(function (response) {
        if (!response || !response.ok) throw httpError(response && response.status ? response.status : 0);
        return Promise.resolve().then(function () {
          return response.json();
        }).catch(function () {
          throw Object.assign(new Error('invalid update response'), { code: 'invalid_json' });
        });
      }).catch(function (error) {
        if (!error || !error.code) {
          if (error) error.code = 'network';
          else throw Object.assign(new Error('network error'), { code: 'network' });
        }
        throw error;
      });
      const timeout = new Promise(function (resolve, reject) {
        timer = setTimeout(function () {
          if (controller) controller.abort();
          reject(Object.assign(new Error('update check timed out'), { code: 'timeout' }));
        }, timeoutMs);
      });
      return Promise.race([request, timeout]).finally(function () {
        clearTimeout(timer);
      });
    }

    function runCheck(manual) {
      const startedAt = now();
      return requestLatest().then(function (payload) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw Object.assign(new Error('invalid update response'), { code: 'invalid_response' });
        }
        if (payload.draft === true || payload.prerelease === true) {
          return { available: false, ignored: true, reason: 'not_stable', localVersion: localVersion.version };
        }
        const remote = parseVersion(payload.tag_name);
        if (!remote) {
          throw Object.assign(new Error('invalid release version'), { code: 'invalid_version' });
        }
        const cached = getCached();
        const next = {
          version: remote.version,
          checkedAt: startedAt,
          notifiedVersion: cached && cached.notifiedVersion
        };
        writeJSON(cacheKey, next);
        return {
          available: compareVersions(remote.version, localVersion.version) > 0,
          version: remote.version,
          localVersion: localVersion.version,
          checkedAt: startedAt,
          cached: false
        };
      });
    }

    function check(settings) {
      const manual = !!(settings && settings.manual);
      if (inFlight) return inFlight;
      const at = now();
      const cached = getCached();
      if (!manual && cached && at - cached.checkedAt < autoTtl) {
        return Promise.resolve(cachedResult(cached));
      }
      if (manual) {
        const previous = Number(readJSON(manualKey) && readJSON(manualKey).at);
        if (Number.isFinite(previous) && at - previous >= 0 && at - previous < manualCooldown) {
          return Promise.resolve(Object.assign(cachedResult(cached), {
            throttled: true,
            retryAfter: manualCooldown - (at - previous)
          }));
        }
        writeJSON(manualKey, { at: at });
      }
      inFlight = runCheck(manual).finally(function () { inFlight = null; });
      return inFlight;
    }

    return {
      API_URL: API_URL,
      DOWNLOAD_URL: DOWNLOAD_URL,
      parseVersion: parseVersion,
      compareVersions: compareVersions,
      isAllowedDownloadUrl: isAllowedDownloadUrl,
      check: check,
      getCached: getCached,
      getLastManualAt: getLastManualAt,
      wasNotified: wasNotified,
      markNotified: markNotified
    };
  }

  return {
    API_URL: API_URL,
    DOWNLOAD_URL: DOWNLOAD_URL,
    parseVersion: parseVersion,
    compareVersions: compareVersions,
    isAllowedDownloadUrl: isAllowedDownloadUrl,
    createUpdateService: createUpdateService
  };
});
