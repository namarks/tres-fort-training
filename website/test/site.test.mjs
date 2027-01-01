import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { buildWebsite } from '../build.mjs';
import { APP_STORE_URL, WEB_APP_URL } from '../home.mjs';
import { PRIVACY_HTML } from '../privacy.mjs';
import { MCP_URL, SHARED_DATA } from '../connect.mjs';

const root = new URL('../', import.meta.url);
execFileSync(process.execPath, ['build.mjs'], { cwd: root });
const pages = new Map([
  ['/', await readFile(new URL('dist/index.html', root), 'utf8')],
  ['/privacy', await readFile(new URL('dist/privacy/index.html', root), 'utf8')],
  ['/connect', await readFile(new URL('dist/connect/index.html', root), 'utf8')],
  ['/terms', await readFile(new URL('dist/terms/index.html', root), 'utf8')],
]);

test('the standalone policy uses the same content as the app policy', () => {
  assert.equal(pages.get('/privacy'), PRIVACY_HTML);
});

test('every local navigation target, image, and font exists in the public build', async () => {
  for (const [pathname, html] of pages) {
    for (const match of html.matchAll(/(?:href|src)="([^"]+)"|url\('([^']+)'\)/g)) {
      const target = match[1] ?? match[2];
      if (target.startsWith('mailto:') || target.startsWith('https://')) continue;
      const url = new URL(target, `https://tresfort.app${pathname}`);
      if (pages.has(url.pathname)) {
        if (url.hash) assert.ok(pages.get(url.pathname).includes(`id="${url.hash.slice(1)}"`), `${pathname}: missing ${target}`);
      } else {
        assert.ok((await stat(new URL(`dist${url.pathname}`, root))).isFile(), `${pathname}: missing ${target}`);
      }
    }
    for (const image of html.matchAll(/<img\b[^>]*>/g)) {
      assert.match(image[0], /\balt="[^"]*"/);
      assert.match(image[0], /\bwidth="\d+"/);
      assert.match(image[0], /\bheight="\d+"/);
    }
    assert.doesNotMatch(html, /<script\b|<iframe\b|<form\b/i);
  }
});

test('mobile approval uses a narrowly claimed, verified app link with a non-authorizing fallback', async () => {
  const aasa = JSON.parse(await readFile(new URL('dist/.well-known/apple-app-site-association', root), 'utf8'));
  assert.deepEqual(aasa.applinks.details[0].appIDs, ['8BA2RY6RCA.com.nmarkspdx.tresfort']);
  assert.deepEqual(aasa.applinks.details[0].components.map(component => component['/']), ['/coach/authorize', '/buddy']);
  const fallback = await readFile(new URL('dist/coach/authorize/index.html', root), 'utf8');
  assert.match(fallback, /No access has been granted/);
  assert.doesNotMatch(fallback, /<script|access_token|refresh_token|passphrase/);
  const headers = await readFile(new URL('dist/_headers', root), 'utf8');
  assert.match(headers, /Referrer-Policy: no-referrer/);
});

test('a buddy link explains the invite without the site ever seeing its code', async () => {
  const page = await readFile(new URL('dist/buddy/index.html', root), 'utf8');
  assert.match(page, /doesn’t send or share anything/);
  assert.match(page, /App Store can’t carry it over/);
  assert.ok(page.includes(APP_STORE_URL) && page.includes(WEB_APP_URL));
  assert.deepEqual(page.match(/<script[^>]*>/g), ['<script src="/assets/buddy.js" defer>']);
  const headers = await readFile(new URL('dist/_headers', root), 'utf8');
  assert.match(headers, /\/buddy\n  Referrer-Policy: no-referrer\n/);
  assert.match(headers, /script-src 'self'/);

  const script = await readFile(new URL('dist/assets/buddy.js', root), 'utf8');
  assert.doesNotMatch(script, /fetch|XMLHttpRequest|sendBeacon|cookie|Storage/);
  const open = (hash, userAgent) => {
    const nodes = {};
    const other = new Set();
    runInNewContext(script, {
      location: { hash }, navigator: { userAgent, maxTouchPoints: 0 }, addEventListener() {},
      document: { getElementById: id => nodes[id] ??= {},
        body: { classList: { toggle: (name, on) => on ? other.add(name) : other.delete(name) } } },
    });
    return { nodes, other: other.has('other') };
  };
  const phone = open('#1234-5678-90ab-cdef', 'iPhone');
  assert.equal(phone.nodes.missing.hidden, true);
  assert.equal(phone.nodes.ways.hidden, false);
  assert.equal(phone.nodes.code.textContent, '1234-5678-90AB-CDEF');
  assert.equal(phone.nodes['open-app'].href, 'tresfort://buddy?code=1234567890ABCDEF');
  assert.equal(phone.nodes['open-web'].href, 'https://app.tresfort.app/#buddies/invite/1234567890ABCDEF');
  assert.equal(phone.other, false);
  assert.equal(open('#1234567890ABCDEF', 'Android').other, true);
  for (const hash of ['', '#1234', '#javascript:alert(1)', '#1234567890ABCDEF0']) {
    const broken = open(hash, 'iPhone');
    assert.equal(broken.nodes.ways.hidden, true);
    assert.equal(broken.nodes['open-app'], undefined);
  }
});

test('the AI setup guide matches the app and the connector it documents', async () => {
  const guide = pages.get('/connect');
  const swift = await readFile(new URL('../ios/TresFort/Profile/CoachConnectView.swift', root), 'utf8');
  const appList = swift.match(/static let sharedData = \[([\s\S]*?)\]/)[1];
  assert.deepEqual([...appList.matchAll(/"([^"]+)"/g)].map(m => m[1]), SHARED_DATA);
  const plugin = JSON.parse(await readFile(new URL('../plugins/tres-fort/.mcp.json', root), 'utf8'));
  assert.equal(plugin.mcpServers['tres-fort'].url, MCP_URL);
  const profile = await readFile(new URL('../ios/TresFort/Profile/ProfileView.swift', root), 'utf8');
  for (const label of ['Set up your AI coach', 'Connect with Claude', 'Copy setup link', 'Copy setup for Codex',
    'Use a connect code', 'Open Très Fort to review access', 'Disconnect all AI apps']) {
    assert.ok(guide.includes(label), `guide is missing ${label}`);
    assert.ok(swift.includes(label) || profile.includes(label), `the app no longer shows ${label}`);
  }
  for (const step of ['Customize → Connectors → Très Fort', 'Always allow']) {
    assert.ok(guide.includes(step), `guide is missing Claude's tool permission step: ${step}`);
  }
  assert.ok(pages.get('/').includes('href="/connect"'), 'home page links the guide');
});

test('the published terms are linked where app directories and members find them', async () => {
  const terms = pages.get('/terms');
  assert.match(terms, /<h1>Terms of service<\/h1>/);
  assert.match(terms, /not a medical service/);
  assert.ok(terms.includes('href="/privacy"'), 'terms link the privacy policy');
  assert.ok(pages.get('/').includes('href="/terms"'), 'home page links the terms');
  assert.ok(pages.get('/connect').includes('href="/terms"'), 'the AI guide links the terms');
  const manifest = JSON.parse(await readFile(new URL('../plugins/tres-fort/.codex-plugin/plugin.json', root), 'utf8'));
  assert.equal(manifest.interface.termsOfServiceURL, 'https://tresfort.app/terms');
  assert.equal(manifest.interface.privacyPolicyURL, 'https://tresfort.app/privacy');
});

test('Android coach and invite links use the configured app-signing certificates, with browser fallbacks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tres-fort-links-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const dist = pathToFileURL(dir + '/');
  const file = new URL('.well-known/assetlinks.json', dist);
  const first = Array(32).fill('af').join(':');
  const second = Array(32).fill('bc').join(':');
  await buildWebsite(dist, first + ', ' + second);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: 'com.nmarkspdx.tresfort',
      sha256_cert_fingerprints: [first.toUpperCase(), second.toUpperCase()] },
  }]);
  const headers = await readFile(new URL('_headers', dist), 'utf8');
  assert.match(headers, /\/\.well-known\/assetlinks\.json\n\s+Content-Type: application\/json/);
  assert.equal((await readFile(new URL('_redirects', dist), 'utf8')).trim(),
    '/join/:code https://tres-fort.nmarkspdx.workers.dev/join/:code 302');
  assert.match(await readFile(new URL('coach/authorize/index.html', dist), 'utf8'), /No access has been granted/);

  // An unconfigured rebuild must remove the previously built association.
  for (const setting of [undefined, first + ',invalid']) {
    await buildWebsite(dist, setting);
    await assert.rejects(stat(file), { code: 'ENOENT' });
  }
});
