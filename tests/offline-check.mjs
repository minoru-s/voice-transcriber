// Exercise the built preview in a temporary Chromium profile. No PWA is installed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 920 },
});
context.setDefaultTimeout(15000);
const errors = [];
context.on('request', request => {
  if (request.method() !== 'GET' || !request.url().startsWith(url) || request.url().startsWith(url + 'models/')) {
    errors.push(request.method() + ' ' + request.url());
  }
});
context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
await context.addInitScript(() => {
  // Observe browser eligibility without allowing a real prompt through.
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    event.stopImmediatePropagation();
    window.browserOfferSeen = event.isTrusted;
  }, true);
});

try {
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Page.enable');
  await page.goto(url);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
  const info = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    const cached = await Promise.all((await caches.keys()).map(async name =>
      (await (await caches.open(name)).keys()).map(req => new URL(req.url).pathname)));
    const manifestUrl = document.querySelector('link[rel="manifest"]').href;
    const response = await fetch(manifestUrl);
    const manifest = await response.json();
    const links = [...document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]')]
      .map(link => ({ src: new URL(link.href).pathname, sizes: link.sizes.value }));
    const icons = [...manifest.icons, ...links];
    const sizes = await Promise.all(icons.map(async icon => {
      const image = new Image();
      image.src = icon.src;
      await image.decode();
      return image.naturalWidth + 'x' + image.naturalHeight;
    }));
    return {
      scope: registration.scope, script: registration.active.scriptURL, files: cached.flat(),
      manifest, icons, sizes, type: response.headers.get('content-type'),
    };
  });
  assert.equal(info.scope, url);
  assert.equal(info.script, url + 'sw.js');
  assert.equal(info.manifest.name, 'Rizuno');
  assert.equal(info.manifest.short_name, 'Rizuno');
  assert.equal(info.manifest.id, '/');
  assert.ok(info.manifest.icons.some(icon => icon.purpose === 'maskable'));
  assert.equal(info.manifest.display, 'standalone');
  assert.equal(new URL(info.manifest.start_url, url).href, url);
  assert.equal(new URL(info.manifest.scope, url).href, url);
  assert.match(info.type, /application\/(manifest\+json|json)/);
  assert.deepEqual(info.sizes, info.icons.map(icon => icon.sizes));
  for (const size of ['32x32', '180x180', '192x192', '512x512']) assert.ok(info.sizes.includes(size));
  for (const path of ['/', '/manifest.webmanifest', ...info.icons.map(icon => icon.src)]) {
    assert.ok(info.files.includes(path), 'Missing from Cache Storage: ' + path);
  }
  assert.ok(!info.files.some(path => path.startsWith('/models/')));
  console.log('PASS: active worker, manifest, decoded icons and shell cache', info.files);
  const { errors: manifestErrors } = await session.send('Page.getAppManifest');
  assert.deepEqual(manifestErrors, []);
  const { installabilityErrors } = await session.send('Page.getInstallabilityErrors');
  console.log('Chromium installability errors', installabilityErrors);

  const line = '夕方には雨が上がりました。';
  await page.evaluate(text => {
    sessionStorage.setItem('kotonote.session.v1', JSON.stringify({
      model: 'base', lang: 'ja', duration: 6,
      rows: [{ start: 0, end: 6, lang: 'ja', text }],
    }));
  }, line);
  await page.reload();
  await page.locator('#rows textarea').waitFor();
  await page.fill('#title', '観察日記');
  await page.locator('#history button[data-id]').filter({ hasText: '観察日記' }).waitFor();
  console.log('Trusted browser invitation observed on reload', await page.evaluate(() => !!window.browserOfferSeen));

  // Only this temporary profile's HTTP cache is cleared. A fresh offline tab must
  // load the app through the worker and read the transcript from IndexedDB.
  await session.send('Network.clearBrowserCache');
  const offline = await context.newPage();
  await page.close();
  await context.setOffline(true);
  const response = await offline.goto(url);
  assert.equal(response.status(), 200);
  assert.ok(response.fromServiceWorker());
  assert.ok(await offline.evaluate(() => !navigator.onLine && self.crossOriginIsolated &&
    [...document.styleSheets].some(sheet => sheet.href && sheet.cssRules.length)));
  await offline.locator('#history button[data-id]').filter({ hasText: '観察日記' }).click();
  const textarea = offline.locator('#rows textarea');
  assert.equal(await textarea.inputValue(), line);
  const edited = line + '虹も見えました。';
  await textarea.fill(edited);
  await offline.locator('#storage').filter({ hasText: '保存済み' }).waitFor();
  const reload = await offline.reload();
  assert.ok(reload.fromServiceWorker());
  assert.equal(await textarea.inputValue(), edited);
  assert.deepEqual(errors, []);
  console.log('PASS: fresh offline tab rendered from service worker, history read, edit and reload');
  assert.deepEqual(installabilityErrors, []);
} finally {
  await context.close();
}
