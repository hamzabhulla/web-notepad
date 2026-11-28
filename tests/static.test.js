'use strict';

// Static checks for the parts of the app that have no server logic to call:
// the PWA manifest, the service worker, the Vercel config, the single-file
// frontend, and the README claims about tests. These pin the documented
// behaviour so a later edit that breaks it fails here first.

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const readJson = (relative) => JSON.parse(read(relative));
const exists = (relative) => fs.existsSync(path.join(root, relative));

describe('project config', () => {
  it('package.json declares Node 18 or later, one runtime dependency, and npm test', () => {
    const pkg = readJson('package.json');
    assert.equal(pkg.name, 'web-notepad');
    assert.match(pkg.engines.node, /18/);
    assert.deepEqual(Object.keys(pkg.dependencies || {}), ['@upstash/redis']);
    assert.equal(pkg.scripts.test, 'node --test');
  });

  it('vercel.json serves public/ directly with no build step', () => {
    const vercel = readJson('vercel.json');
    assert.equal(vercel.outputDirectory, 'public');
    assert.ok(!('buildCommand' in vercel));
    assert.ok(!('builds' in vercel));
  });

  it('vercel.json sets the security headers the README documents', () => {
    const vercel = readJson('vercel.json');
    const all = vercel.headers.flatMap((entry) => entry.headers);
    const csp = all.find((header) => header.key === 'Content-Security-Policy');
    assert.ok(csp, 'CSP header present');
    assert.match(csp.value, /default-src 'self'/);
    assert.equal(
      all.find((header) => header.key === 'X-Content-Type-Options').value,
      'nosniff',
    );
    const sw = vercel.headers.find((entry) => entry.source === '/sw.js');
    assert.equal(
      sw.headers.find((header) => header.key === 'Cache-Control').value,
      'no-cache',
    );
  });
});

describe('PWA files', () => {
  it('manifest.json is a standalone app with icons and a New note shortcut', () => {
    const manifest = readJson('public/manifest.json');
    assert.equal(manifest.name, 'Easy Notepad');
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    const sizes = manifest.icons.map((icon) => icon.sizes);
    assert.ok(sizes.includes('192x192'));
    assert.ok(sizes.includes('512x512'));
    for (const icon of manifest.icons) {
      assert.ok(exists('public' + icon.src), `icon exists: ${icon.src}`);
    }
    const shortcut = manifest.shortcuts.find((entry) => entry.name === 'New note');
    assert.equal(shortcut.url, '/?new=1');
  });

  it('service worker caches the app shell, skips /api/, and falls back to cache offline', () => {
    const sw = read('public/sw.js');
    assert.match(sw, /addEventListener\('install'/);
    assert.match(sw, /addEventListener\('activate'/);
    assert.match(sw, /addEventListener\('fetch'/);
    assert.match(sw, /startsWith\('\/api\/'\)/);
    assert.match(sw, /caches\.match/);
    assert.match(sw, /'\/', '\/manifest\.json'/);
  });
});

describe('frontend (public/index.html)', () => {
  it('is a single self-contained file with no external JavaScript', () => {
    const html = read('public/index.html');
    assert.ok(html.length > 10000, 'single file is substantial');
    assert.ok(!/<script[^>]+src=/i.test(html), 'no external script tags');
    assert.match(html, /localStorage/);
    assert.match(html, /np\.notes/);
  });

  it('sanitizer removes dangerous elements, event handlers, and javascript: links', () => {
    const html = read('public/index.html');
    assert.match(html, /Sanitizer/);
    assert.match(html, /script,style,iframe,object,embed/);
    assert.match(html, /\^on\/i/);
    assert.match(html, /javascript:/i);
  });

  it('undo history is capped at 80 steps, 15 for very large notes', () => {
    const html = read('public/index.html');
    assert.match(html, /cap=s\.h\.length>2e5\?15:80/);
  });

  it('registers the install prompt and the service worker on secure origins', () => {
    const html = read('public/index.html');
    assert.match(html, /beforeinstallprompt/);
    assert.match(html, /serviceWorker/);
    assert.match(html, /isSecureContext/);
  });

  it('sync uses the /api/notes endpoint with the x-sync-key header', () => {
    const html = read('public/index.html');
    assert.match(html, /\/api\/notes/);
    assert.match(html, /x-sync-key/);
  });
});

describe('API surface', () => {
  it('api/notes.js and api/health.js exist and export a handler function', () => {
    // Checked from source text, not by requiring them: requiring them here
    // would load '@upstash/redis', which the API tests mock instead.
    for (const file of ['api/notes.js', 'api/health.js']) {
      assert.ok(exists(file), `${file} exists`);
      assert.match(read(file), /module\.exports = async \(req, res\)/);
    }
  });

  it('docs/API.md documents the same endpoints the code serves', () => {
    const api = read('docs/API.md');
    assert.match(api, /GET \/api\/health/);
    assert.match(api, /GET \/api\/notes/);
    assert.match(api, /PUT \/api\/notes/);
    assert.match(api, /500 notes/);
    assert.match(api, /storage_not_configured/);
    assert.match(api, /invalid_sync_key/);
  });
});

describe('README', () => {
  it('no longer says there are no automated tests', () => {
    const readme = read('README.md');
    assert.ok(!/None yet/.test(readme), 'no "None yet" for tests');
    assert.ok(!/no automated tests/i.test(readme));
    assert.ok(!/There are no automated tests/.test(readme));
  });

  it('documents the automated tests and how to run them', () => {
    const readme = read('README.md');
    assert.match(readme, /Automated tests/);
    assert.match(readme, /tests\//);
    assert.match(readme, /npm test/);
  });
});
