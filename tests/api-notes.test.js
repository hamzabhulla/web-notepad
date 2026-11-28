'use strict';

// Tests for api/notes.js, the live sync endpoint (GET /api/notes, PUT /api/notes).
// Redis is the in-memory FakeRedis from helpers.js. No network, no real Redis.

const { describe, it, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const {
  FakeRedis,
  installFakeRedis,
  uninstallFakeRedis,
  namespaceFor,
  seedNote,
  loadFresh,
  call,
  VALID_KEY,
  setEnv,
  clearTestEnv,
} = require('./helpers');

installFakeRedis();
after(() => uninstallFakeRedis());

const CONFIGURED = {
  UPSTASH_REDIS_REST_URL: 'https://example.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'test-token',
};

function note(overrides = {}) {
  return {
    id: 'note-abcdef',
    title: 'Shopping',
    html: '<p>milk</p>',
    updated: 1000,
    deleted: false,
    pinned: false,
    ...overrides,
  };
}

describe('api/notes', () => {
  let handler;

  beforeEach(() => {
    FakeRedis.reset();
    clearTestEnv();
    setEnv(CONFIGURED);
    handler = loadFresh('api/notes.js');
  });

  afterEach(() => {
    clearTestEnv();
  });

  it('returns 503 storage_not_configured when Redis is not configured', async () => {
    clearTestEnv();
    const unconfigured = loadFresh('api/notes.js');
    const { status, body } = await call(unconfigured, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
    });
    assert.equal(status, 503);
    assert.equal(body.error, 'storage_not_configured');
  });

  it('returns 401 invalid_sync_key for a missing, short, or too-long key', async () => {
    for (const key of [undefined, '', 'short', 'x'.repeat(15), 'x'.repeat(129)]) {
      const headers = key === undefined ? {} : { 'x-sync-key': key };
      const { status, body } = await call(handler, { method: 'GET', headers });
      assert.equal(status, 401, `key ${JSON.stringify(key)}`);
      assert.equal(body.error, 'invalid_sync_key');
    }
  });

  it('accepts a 16-character key and a 128-character key', async () => {
    for (const key of ['x'.repeat(16), 'x'.repeat(128)]) {
      const { status, body } = await call(handler, {
        method: 'GET',
        headers: { 'x-sync-key': key },
      });
      assert.equal(status, 200, `key length ${key.length}`);
      assert.deepEqual(body, { notes: [] });
    }
  });

  it('returns 405 method_not_allowed for other methods, with an Allow header', async () => {
    const { status, body, headers } = await call(handler, {
      method: 'POST',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note() },
    });
    assert.equal(status, 405);
    assert.equal(body.error, 'method_not_allowed');
    assert.equal(headers.allow, 'GET, PUT');
  });

  it('PUT creates a note and GET returns it, by id and in the list', async () => {
    const created = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note() },
    });
    assert.equal(created.status, 200);
    assert.deepEqual(created.body, { ok: true });

    const byId = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(byId.status, 200);
    assert.equal(byId.body.note.id, 'note-abcdef');
    assert.equal(byId.body.note.title, 'Shopping');

    const list = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
    });
    assert.equal(list.status, 200);
    assert.equal(list.body.notes.length, 1);
    assert.equal(list.body.notes[0].id, 'note-abcdef');
  });

  it('GET one unknown note returns 404 not_found', async () => {
    const { status, body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'no-such-note' },
    });
    assert.equal(status, 404);
    assert.equal(body.error, 'not_found');
  });

  it('GET an empty collection returns an empty notes list', async () => {
    const { status, body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
    });
    assert.equal(status, 200);
    assert.deepEqual(body, { notes: [] });
  });

  it('PUT rejects a missing note and badly formed ids with 400 bad_note', async () => {
    const badBodies = [
      {},
      { note: null },
      { note: { title: 'no id' } },
      { note: note({ id: 'short' }) },
      { note: note({ id: 'bad id with spaces!' }) },
      { note: note({ id: 'x'.repeat(41) }) },
    ];
    for (const body of badBodies) {
      const { status, body: out } = await call(handler, {
        method: 'PUT',
        headers: { 'x-sync-key': VALID_KEY },
        body,
      });
      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(out.error, 'bad_note');
    }
  });

  it('PUT truncates a title to 200 characters', async () => {
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ title: 't'.repeat(250) }) },
    });
    const { body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(body.note.title.length, 200);
  });

  it('PUT with deleted true clears the stored html', async () => {
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ html: '<p>gone</p>', deleted: true }) },
    });
    const { body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(body.note.html, '');
    assert.equal(body.note.deleted, true);
  });

  it('PUT caps extra page to 12 characters and extra items to 2000', async () => {
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: {
        note: note({
          extra: {
            page: 'a4-landscape-extra-long',
            items: Array.from({ length: 2500 }, (_, i) => ({ x: i })),
          },
        }),
      },
    });
    const { body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(body.note.extra.page.length, 12);
    assert.equal(body.note.extra.items.length, 2000);
  });

  it('PUT rejects a note over the size limit with 413 note_too_large', async () => {
    const { status, body } = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ html: 'x'.repeat(3000001) }) },
    });
    assert.equal(status, 413);
    assert.equal(body.error, 'note_too_large');
  });

  it('PUT with an older timestamp is stale and does not overwrite the newer note', async () => {
    seedNote(VALID_KEY, note({ updated: 2000, title: 'newer' }));
    const { status, body } = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ updated: 1000, title: 'older' }) },
    });
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true, stale: true });

    const { body: fetched } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(fetched.note.title, 'newer');
    assert.equal(fetched.note.updated, 2000);
  });

  it('PUT with a newer timestamp overwrites the older note', async () => {
    seedNote(VALID_KEY, note({ updated: 1000, title: 'older' }));
    const { status, body } = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ updated: 3000, title: 'newer' }) },
    });
    assert.equal(status, 200);
    assert.deepEqual(body, { ok: true });

    const { body: fetched } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { id: 'note-abcdef' },
    });
    assert.equal(fetched.note.title, 'newer');
    assert.equal(fetched.note.updated, 3000);
  });

  it('PUT returns 429 too_many_notes for a new note at the 500-note limit', async () => {
    for (let i = 0; i < 500; i++) {
      seedNote(VALID_KEY, note({ id: `note-${String(i).padStart(4, '0')}` }));
    }
    const { status, body } = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ id: 'note-new-one' }) },
    });
    assert.equal(status, 429);
    assert.equal(body.error, 'too_many_notes');
  });

  it('PUT still updates an existing note at the 500-note limit', async () => {
    for (let i = 0; i < 500; i++) {
      seedNote(VALID_KEY, note({ id: `note-${String(i).padStart(4, '0')}` }));
    }
    const { status } = await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note({ id: 'note-0001', title: 'edited', updated: 5000 }) },
    });
    assert.equal(status, 200);
  });

  it('GET meta=1 returns metadata only, with no note bodies', async () => {
    seedNote(VALID_KEY, note({ title: 'One', updated: 1000, pinned: true }));
    seedNote(VALID_KEY, note({ id: 'note-second1', title: 'Two', updated: 2000 }));
    const { status, body } = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
      query: { meta: '1' },
    });
    assert.equal(status, 200);
    assert.equal(body.notes.length, 2);
    for (const entry of body.notes) {
      assert.deepEqual(Object.keys(entry).sort(), ['deleted', 'id', 'pinned', 'title', 'updated']);
      assert.ok(!('html' in entry));
    }
    const pinned = body.notes.find((entry) => entry.id === 'note-abcdef');
    assert.equal(pinned.pinned, true);
  });

  it('stores notes under the SHA-256 hash of the key, never under the raw key', async () => {
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note() },
    });
    const namespaces = [...FakeRedis.store.keys()];
    assert.deepEqual(namespaces, [namespaceFor(VALID_KEY)]);
    assert.ok(!namespaces[0].includes(VALID_KEY));
    assert.match(namespaces[0], /^notepad:[0-9a-f]{64}$/);
  });

  it('different sync keys land in different namespaces', async () => {
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': VALID_KEY },
      body: { note: note() },
    });
    await call(handler, {
      method: 'PUT',
      headers: { 'x-sync-key': 'another-sync-key-789' },
      body: { note: note({ id: 'note-other12' }) },
    });
    assert.equal(FakeRedis.store.size, 2);
    assert.ok(FakeRedis.store.has(namespaceFor(VALID_KEY)));
    assert.ok(FakeRedis.store.has(namespaceFor('another-sync-key-789')));

    const list = await call(handler, {
      method: 'GET',
      headers: { 'x-sync-key': VALID_KEY },
    });
    assert.equal(list.body.notes.length, 1);
  });
});
