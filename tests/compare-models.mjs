// macOS: node tests/compare-models.mjs --generate
// Reuse those same WAVs: node tests/compare-models.mjs [small] [turbo]
// Short synthetic examples, not estimates for real lectures or other devices.
import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const directory = '/private/tmp/kotonote-samples';
const references = {
  'ja-1': '勾配降下法では、損失関数の勾配を使って重みを更新します。学習率が大きすぎると、解が発散することがあります。',
  'ja-2': '次に、行列の固有値と固有ベクトルを求めます。対称行列では、異なる固有値に対応する固有ベクトルは直交します。',
  'en-1': 'In gradient descent, we use the gradient of the loss function to update the weights. If the learning rate is too high, the algorithm can diverge.',
  'en-2': 'Next, we calculate the eigenvalues and eigenvectors of the matrix. For a symmetric matrix, eigenvectors corresponding to distinct eigenvalues are orthogonal.',
};
if (process.argv.includes('--generate')) {
  await mkdir(directory, { recursive: true });
  for (const [id, reference] of Object.entries(references)) {
    const [voice, rate] = id.startsWith('ja') ? ['Kyoko', '185'] : ['Samantha', '165'];
    const path = directory + '/' + id;
    execFileSync('say', ['-v', voice, '-r', rate, '-o', path + '.aiff', reference]);
    execFileSync('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', path + '.aiff', path + '.wav']);
  }
  console.log('Generated samples in', directory);
  process.exit(0);
}

function units(lang, text) {
  const clean = text.normalize('NFKC').toLowerCase().replace(/\p{P}/gu, ' ').trim();
  return lang === 'ja' ? Array.from(clean.replace(/\s/g, '')) : clean.split(/\s+/).filter(Boolean);
}

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (const token of a) {
    const next = [row[0] + 1];
    b.forEach((other, i) => next.push(Math.min(next[i] + 1, row[i + 1] + 1, row[i] + Number(token !== other))));
    row = next;
  }
  return row[b.length];
}

const samples = await Promise.all(Object.keys(references).map(async id => ({
  id, lang: id.slice(0, 2), wav: await readFile(directory + '/' + id + '.wav', 'base64'),
})));
const models = process.argv.length > 2 ? process.argv.slice(2) : ['small', 'turbo'];
const server = await createServer({ server: { host: '127.0.0.1', port: 5287, hmr: false } });
try {
  await server.listen();
  const base = server.resolvedUrls.local[0];
  for (const model of models) {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const parts = new Map();
      page.on('request', req => {
        const path = new URL(req.url()).pathname;
        if (req.method() === 'GET' && path.includes('/onnx/')) parts.set(path, (parts.get(path) || 0) + 1);
      });
      page.on('console', msg => console.log(model, msg.text()));
      page.on('pageerror', error => console.error(error));
      page.on('requestfailed', req => console.error(req.url(), req.failure()));
      page.on('response', res => { if (res.status() >= 400) console.error(res.url(), res.status()); });
      const testUrl = base + 'tests/comparison.html';
      await page.route('**/*', route => {
        const url = route.request().url();
        if (url === testUrl) return route.fulfill({
          headers: server.config.server.headers, contentType: 'text/html',
          body: '<!doctype html><title>Local speech comparison</title>',
        });
        if (url.startsWith(base) || url.startsWith('blob:')) return route.continue();
        return route.abort();
      });
      await page.goto(testUrl);
      const rows = await page.evaluate(async ({ samples, model }) => {
        const context = new OfflineAudioContext(1, 1, 16000);
        const worker = new Worker('/src/recognizer.worker.js', { type: 'module' });
        function send(message, expected) {
          return new Promise((resolve, reject) => {
            const start = performance.now();
            const timeout = setTimeout(() => reject(new Error('Timed out: ' + expected)), 180000);
            worker.onerror = event => reject(new Error(event.message || 'Failed to start worker'));
            worker.onmessage = ({ data }) => {
              if (data.type === 'progress') return;
              clearTimeout(timeout);
              if (data.type !== expected) return reject(new Error('Unexpected message: ' + data.type));
              resolve({ ms: Math.round(performance.now() - start), text: data.text });
            };
            worker.postMessage(message, message.audio ? [message.audio.buffer] : []);
          });
        }
        try {
          console.log('isolated', self.crossOriginIsolated, 'logical cores', navigator.hardwareConcurrency);
          const init = await send({ type: 'init', model }, 'ready');
          console.log('init', init.ms, 'ms');
          const results = [];
          for (const { id, lang, wav } of samples) {
            const bytes = Uint8Array.from(atob(wav), c => c.charCodeAt(0));
            const data = await context.decodeAudioData(bytes.buffer);
            if (!data.length) throw new Error('Empty sample: ' + id);
            const audio = data.getChannelData(0).slice();
            const row = await send({ type: 'transcribe', lang, audio }, 'text');
            console.log(id, row.ms, 'ms', row.text);
            results.push({ ...row, id, lang, duration: data.duration });
          }
          return results;
        } finally {
          worker.terminate();
        }
      }, { samples, model });
      console.log(model, 'ONNX parts', parts.size, 'duplicate GETs', [...parts].filter(([, n]) => n > 1));
      for (const lang of ['ja', 'en']) {
        let errors = 0, count = 0, ms = 0, seconds = 0;
        for (const row of rows.filter(row => row.lang === lang)) {
          const expected = units(lang, references[row.id]);
          errors += distance(expected, units(lang, row.text));
          count += expected.length;
          ms += row.ms;
          seconds += row.duration;
        }
        const metric = lang === 'ja' ? 'CER' : 'WER';
        console.log(model, lang, metric, errors + '/' + count, (100 * errors / count).toFixed(1) + '%',
          ms, 'ms for', seconds.toFixed(2), 's of audio; RTF', (ms / 1000 / seconds).toFixed(3));
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}
