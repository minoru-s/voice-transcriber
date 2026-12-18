// Run from the project root with node tests/worker-check.mjs /path/to/ja.wav /path/to/en.wav
// The samples are decoded in a local, silent OfflineAudioContext. No microphone is used.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const samples = await Promise.all(['ja', 'en'].map(async (lang, index) => {
  const path = process.argv[index + 2] || '/private/tmp/kotonote-samples/' + lang + '.wav';
  return { lang, wav: await readFile(path, 'base64') };
}));

const server = await createServer({ server: { host: '127.0.0.1', port: 5286 } });
let browser;
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('console', msg => console.log(msg.type(), msg.text()));
  page.on('pageerror', error => console.error(error));
  page.on('requestfailed', req => console.error(req.url(), req.failure()));
  page.on('response', res => { if (res.status() >= 400) console.error(res.url(), res.status()); });
  const external = [];
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === base + 'tests/worker-check.html') {
      return route.fulfill({
        headers: server.config.server.headers, contentType: 'text/html',
        body: '<!doctype html><title>Whisper worker test</title>',
      });
    }
    if (url.startsWith(base) || url.startsWith('blob:')) return route.continue();
    external.push(url);
    return route.abort();
  });
  await page.goto(base + 'tests/worker-check.html');
  const texts = await page.evaluate(async samples => {
    console.log('crossOriginIsolated', self.crossOriginIsolated);
    const worker = new Worker('/src/recognizer.worker.js', { type: 'module' });
    const context = new OfflineAudioContext(1, 1, 16000);
    function send(message, expected) {
      return new Promise((resolve, reject) => {
        const start = performance.now();
        const timeout = setTimeout(() => reject(new Error('Timeout: ' + expected)), 90000);
        worker.onerror = event => reject(new Error(event.message || 'Failed to start worker'));
        worker.onmessage = ({ data }) => {
          if (data.type === 'progress') return;
          clearTimeout(timeout);
          if (data.type !== expected) return reject(new Error('Unexpected message: ' + data.type));
          console.log(message.lang ?? 'init', Math.round(performance.now() - start), 'ms', data.text ?? '');
          resolve(data.text);
        };
        worker.postMessage(message, message.audio ? [message.audio.buffer] : []);
      });
    }
    try {
      await send({ type: 'init' }, 'ready');
      const results = {};
      for (const { lang, wav } of samples) {
        const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
        const data = await context.decodeAudioData(bytes.buffer);
        const audio = data.getChannelData(0).slice();
        results[lang] = await send({ type: 'transcribe', lang, audio }, 'text');
      }
      return results;
    } finally {
      worker.terminate();
    }
  }, samples);
  assert.deepEqual(external, []);
  assert.match(texts.ja, /[ぁ-んァ-ヶ一-龯]/);
  assert.match(texts.en, /[a-z]+/i);
} finally {
  await browser?.close();
  await server.close();
}
