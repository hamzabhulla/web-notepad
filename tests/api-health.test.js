'use strict';

// Tests for api/health.js (GET /api/health).
// Redis is the in-memory FakeRedis from helpers.js. No network, no real Redis.

const { describe, it, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  FakeRedis,
  installFakeRedis,
  uninstallFakeRedis,
  loadFresh,
  call,
  setEnv,
  clearTestEnv,
} = require('./helpers');

installFakeRedis();
after(() => uninstallFakeRedis());

describe('api/health', () => {
  let handler;

  beforeEach(() => {
    FakeRedis.reset();
    clearTestEnv();
    handler = loadFresh('api/health.js');
  });

  afterEach(() => {
    clearTestEnv();
  });

  it('reports storage missing with a hint when no Redis variables are set', async () => {
    const { status, body } = await call(handler, { method: 'GET' });
    assert.equal(status, 200);
    assert.equal(body.api, 'up');
    assert.equal(body.storage, 'missing');
    assert.match(body.hint, /Upstash Redis/);
    assert.ok(Array.isArray(body.seenVariableNames));
    assert.ok(!('redis' in body));
    // The response never leaks a credential value, only variable names.
    assert.ok(!JSON.stringify(body).includes('test-token'));
  });

  it('reports storage configured and redis ok when Redis pings', async () => {
    setEnv({
      UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'test-token',
    });
    handler = loadFresh('api/health.js');
    const { status, body } = await call(handler, { method: 'GET' });
    assert.equal(status, 200);
    assert.equal(body.api, 'up');
    assert.equal(body.storage, 'configured');
    assert.equal(body.redis, 'ok');
    assert.equal(FakeRedis.instances.length, 1);
    assert.equal(FakeRedis.instances[0].url, 'https://example.upstash.io');
    assert.equal(FakeRedis.instances[0].token, 'test-token');
  });

  it('reports redis error with a short detail when Redis ping fails', async () => {
    setEnv({
      UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
      UPSTASH_REDIS_REST_TOKEN: 'test-token',
    });
    FakeRedis.pingShouldFail = true;
    handler = loadFresh('api/health.js');
    const { status, body } = await call(handler, { method: 'GET' });
    assert.equal(status, 200);
    assert.equal(body.api, 'up');
    assert.equal(body.storage, 'configured');
    assert.equal(body.redis, 'error');
    assert.equal(typeof body.detail, 'string');
    assert.ok(body.detail.length > 0);
    assert.ok(body.detail.length <= 160);
  });

  it('also accepts the KV-prefixed variable names', async () => {
    setEnv({
      KV_REST_API_URL: 'https://kv-example.upstash.io',
      KV_REST_API_TOKEN: 'kv-token',
    });
    handler = loadFresh('api/health.js');
    const { status, body } = await call(handler, { method: 'GET' });
    assert.equal(status, 200);
    assert.equal(body.storage, 'configured');
    assert.equal(body.redis, 'ok');
    assert.equal(FakeRedis.instances[0].url, 'https://kv-example.upstash.io');
  });

  it('derives Redis credentials from a rediss:// connection string', async () => {
    setEnv({
      REDIS_URL: 'rediss://default:secret-token@example.upstash.io:6379',
    });
    handler = loadFresh('api/health.js');
    const { status, body } = await call(handler, { method: 'GET' });
    assert.equal(status, 200);
    assert.equal(body.storage, 'configured');
    assert.equal(body.redis, 'ok');
    assert.equal(FakeRedis.instances[0].url, 'https://example.upstash.io');
    assert.equal(FakeRedis.instances[0].token, 'secret-token');
  });

  it('sets Cache-Control no-store on the response', async () => {
    const { headers } = await call(handler, { method: 'GET' });
    assert.equal(headers['cache-control'], 'no-store');
  });
});
