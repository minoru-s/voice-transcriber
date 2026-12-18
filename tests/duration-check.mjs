// Accelerate the recording clock in an isolated local page. Feed only synthetic audio.
// Use a stub decoder to verify that the final audio is flushed and its text saved.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';

const sample = resolve(process.argv[2] || '/private/tmp/kotonote-samples/ja.wav');
const browser = await chromium.launch({ args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--use-file-for-fake-audio-capture=' + sample,
] });
try {
  const page = await browser.newPage({ permissions: ['microphone'] });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  await page.addInitScript(() => {
    window.addEventListener('beforeinstallprompt', e => {
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);
    const now = performance.now.bind(performance);
    window.extra = 0;
    performance.now = () => now() + window.extra;
    window.Worker = class {
      postMessage(message) {
        const data = message.type === 'init' ? { type: 'ready' } : { type: 'text', text: 'テスト音声' };
        setTimeout(() => this.onmessage?.({ data }), 75);
      }
      terminate() { this.onmessage = null; }
    };
    const devices = navigator.mediaDevices;
    const get = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async params => {
      const stream = await get(params);
      window.lastTrack = stream.getAudioTracks()[0];
      return stream;
    };
  });
  const advance = async seconds => {
    await page.evaluate(n => { window.extra += n * 1000; }, seconds);
    await page.waitForTimeout(300);
  };
  await page.goto('http://127.0.0.1:4173/');
  await page.click('#start');
  await page.waitForSelector('#pause');
  const alert = page.locator('#durationWarning');
  await advance(149 * 60);
  assert.equal(await alert.isVisible(), false);
  await page.click('#pause');
  await advance(40 * 60);
  assert.equal(await alert.isVisible(), false);
  await page.click('#resume');
  await advance(60);
  await alert.waitFor();
  assert.match(await page.innerText('#remaining'), /^(30:00|29:5\d)$/);
  await page.click('#extend');
  await advance(149 * 60);
  assert.equal(await alert.isVisible(), false);
  await advance(60);
  await alert.waitFor();
  await advance(29 * 60);
  assert.equal(await page.innerText('#state'), '文字起こし中');
  await advance(60);
  await page.waitForSelector('#start:enabled');
  assert.match(await page.innerText('#error'), /180分/);
  assert.equal(await page.evaluate(() => window.lastTrack.readyState), 'ended');
  assert.equal(await alert.isVisible(), false);
  assert.equal(await page.isVisible('#save'), false);
  await page.locator('#storage').filter({ hasText: '保存済み' }).waitFor();
  await page.reload();
  await page.waitForSelector('#rows textarea');
  assert.equal(await page.inputValue('#rows textarea'), 'テスト音声');
  console.log('PASS: paused time excluded, 150 min prompt, extension, 180 min timeout, drain, release, reload');
  await page.click('#start');
  await page.waitForSelector('#pause');
  await advance(149 * 60);
  assert.equal(await alert.isVisible(), false);
  await advance(60);
  await page.click('#endNow');
  await page.waitForSelector('#save[open] #later');
  assert.equal(await page.evaluate(() => window.lastTrack.readyState), 'ended');
  assert.deepEqual(errors, []);
  console.log('PASS: append starts a new timer and manual stop offers a local file');
} finally {
  await browser.close();
}
