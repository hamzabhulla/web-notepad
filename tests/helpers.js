'use strict';

// Test-only helper. No app code lives here.
// The API functions require '@upstash/redis' at load time, so the tests
// intercept that one require and hand back an in-memory FakeRedis instead.
// No network and no real Redis are ever touched.

const Module = require('module');
const crypto = require('crypto');
const path = require('path');

class FakeRedis {
  static store = new Map(); // namespace -> Map(id -> note object)
  static instances = [];
  static pingShouldFail = false;

  static reset() {
    FakeRedis.store.clear();
    FakeRedis.instances.length = 0;
    FakeRedis.pingShouldFail = false;
  }

  constructor({ url, token } = {}) {
    this.url = url;
    this.token = token;
    FakeRedis.instances.push(this);
  }

  async ping() {
    if (FakeRedis.pingShouldFail) throw new Error('redis down');
    return 'PONG';
  }

  _map(ns) {
    if (!FakeRedis.store.has(ns)) FakeRedis.store.set(ns, new Map());
    return FakeRedis.store.get(ns);
  }

  async hget(ns, id) {
    const value = this._map(ns).get(String(id));
    return value === undefined ? null : JSON.parse(JSON.stringify(value));
  }

  async hgetall(ns) {
    const out = {};
    for (const [key, value] of this._map(ns)) out[key] = JSON.parse(JSON.stringify(value));
    return out;
  }

  async hlen(ns) {
    return this._map(ns).size;
  }

  async hset(ns, obj) {
    const map = this._map(ns);
    for (const [key, value] of Object.entries(obj)) {
      map.set(key, JSON.parse(JSON.stringify(value)));
    }
    return 1;
  }
}

let originalLoad = null;

function installFakeRedis() {
  if (originalLoad) return FakeRedis;
  originalLoad = Module._load;
  Module._load = function (request, ...args) {
    if (request === '@upstash/redis') return { Redis: FakeRedis };
    return originalLoad.call(this, request, ...args);
  };
  return FakeRedis;
}

function uninstallFakeRedis() {
  if (originalLoad) {
    Module._load = originalLoad;
    originalLoad = null;
  }
}

function namespaceFor(key) {
  return 'notepad:' + crypto.createHash('sha256').update(key).digest('hex');
}

function seedNote(key, note) {
  const ns = namespaceFor(key);
  if (!FakeRedis.store.has(ns)) FakeRedis.store.set(ns, new Map());
  FakeRedis.store.get(ns).set(note.id, JSON.parse(JSON.stringify(note)));
}

function loadFresh(relativePath) {
  const full = path.resolve(__dirname, '..', relativePath);
  delete require.cache[full];
  return require(full);
}

function mockRes() {
  const res = {
    statusCode: null,
    body: undefined,
    headers: {},
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
  };
  return res;
}

function mockReq({ method = 'GET', headers = {}, query = {}, body } = {}) {
  return { method, headers, query, body };
}

async function call(handler, options) {
  const req = mockReq(options);
  const res = mockRes();
  await handler(req, res);
  return { req, res, status: res.statusCode, body: res.body, headers: res.headers };
}

const VALID_KEY = 'test-sync-key-123456';

const ENV_VARS = [
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'KV_REST_API_URL',
  'KV_REST_API_TOKEN',
  'KV_REST_API_READ_ONLY_TOKEN',
  'STORAGE_REST_API_URL',
  'STORAGE_REST_API_TOKEN',
  'REDIS_URL',
  'UPSTASH_REDIS_URL',
];

function setEnv(vars) {
  for (const [key, value] of Object.entries(vars)) process.env[key] = value;
}

function clearTestEnv() {
  for (const key of ENV_VARS) delete process.env[key];
}

module.exports = {
  FakeRedis,
  installFakeRedis,
  uninstallFakeRedis,
  namespaceFor,
  seedNote,
  loadFresh,
  mockRes,
  mockReq,
  call,
  VALID_KEY,
  setEnv,
  clearTestEnv,
};
