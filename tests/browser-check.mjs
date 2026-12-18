// node tests/browser-check.mjs [URL] [directory containing ja.wav and en.wav]
import assert from 'node:assert/strict';
import { access, mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:4173/';
const samples = process.argv[3] || '/private/tmp/kotonote-samples';
const out = new URL(url).protocol === 'https:' ? 'artifacts/live/' : 'artifacts/';
await mkdir(out, { recursive: true });

async function check(lang) {
  const wav = resolve(samples, lang + '.wav');
  await access(wav);
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--use-file-for-fake-audio-capture=' + wav + '%noloop',
    ],
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 960 },
    permissions: ['microphone'],
  });
  const screenshot = phase => page.screenshot({ path: out + lang + '-' + phase + '.png', fullPage: true });
  const problems = [];
  const report = detail => {
    console.error(lang, detail);
    problems.push(detail);
  };
  page.on('pageerror', error => report(error.stack || error.message));
  page.on('console', msg => {
    if (msg.type() === 'error') report('console: ' + msg.text());
  });
  page.on('response', res => {
    if (res.status() >= 400) report('HTTP ' + res.status() + ' ' + res.url());
  });
  page.on('requestfailed', req => report(req.failure()?.errorText + ' ' + req.url()));

  try {
    await page.goto(url);
    await page.waitForSelector('#start:enabled',{timeout:10000});
    const state = page.locator('#state');
    assert.equal((await state.innerText()).trim(), '待機中');
    await page.click('#model');
    await page.click('#base');
    if (lang === 'en') {
      await page.click('#language');
      await page.click('#en');
    }
    assert.equal(await page.getAttribute('#' + lang, 'aria-pressed'), 'true');
    await screenshot('idle');
    const start = Date.now();
    await page.click('#start');
    await page.waitForFunction(() =>
      document.querySelector('#state').textContent.includes('文字起こし中') ||
      !document.querySelector('#error').hidden, null, { timeout: 180000 });
    assert.equal(await page.isVisible('#error'), false, await page.innerText('#error'));
    const recording = Date.now();
    const permission = await page.evaluate(async () => (await navigator.permissions.query({ name: 'microphone' })).state);
    console.log(lang, 'microphone', permission, 'ready in', recording - start, 'ms');
    assert.equal(permission, 'granted');

    // The two samples include short leading and trailing silence and end within 8 s.
    await page.waitForTimeout(3000);
    await screenshot('recording');
    await page.waitForTimeout(Math.max(0, recording + 8200 - Date.now()));
    await page.waitForSelector('#rows textarea', {timeout: 30000});
    assert.equal(await page.innerText('#state'), '文字起こし中');
    console.log(lang, 'text visible before stop,', Date.now() - recording, 'ms');
    await page.click('#stop');
    const stop = Date.now();
    await page.locator('#start:visible:enabled, #error:visible').first().waitFor({ timeout: 90000 });
    assert.equal(await page.isVisible('#error'), false, await page.innerText('#error'));
    const rows = await page.locator('#rows textarea').evaluateAll(nodes => nodes.map(node => node.value.trim()));
    console.log(lang, 'finished in', Date.now() - stop, 'ms after stop', rows);
    assert.match(rows.join(' '), lang === 'ja' ? /[ぁ-んァ-ヶ一-龯]{2,}/ : /[a-z]+\s+[a-z]+/i);
    await page.waitForSelector('#save[open] #later');
    assert.match(await page.innerText('#saveTitle'), /文字起こしを端末に保存/);
    const [txt] = await Promise.all([
      page.waitForEvent('download'), page.click('[data-export="text"]'),
    ]);
    assert.equal((await readFile(await txt.path(), 'utf8')).trim(), rows.join('\n'));
    await screenshot('result');

    await page.click('#download');
    const [download] = await Promise.all([
      page.waitForEvent('download'), page.click('[data-export="srt"]'),
    ]);
    assert.match(download.suggestedFilename(), /\.srt$/i);
    const file = out + lang + '.srt';
    await download.saveAs(file);
    const srt = (await readFile(file, 'utf8')).trim().replace(/\r\n/g, '\n');
    const cues = srt.split(/\n\n+/);
    assert.equal(cues.length, rows.length);
    for (const [index, cue] of cues.entries()) {
      const [number, time, ...lines] = cue.split('\n');
      assert.equal(number, String(index + 1));
      assert.match(time, /^\d{2}:\d{2}:\d{2},\d{3} --> \d{2}:\d{2}:\d{2},\d{3}$/);
      assert.equal(lines.join('\n'), rows[index]);
    }
    assert.deepEqual(problems, []);
    console.log(lang, 'PASS', file);
  } catch (error) {
    console.error(lang, await page.locator('#state, #error').allTextContents().catch(() => []));
    await screenshot('failure').catch(() => {});
    throw error;
  } finally {
    await browser.close();
  }
}

for (const lang of ['ja', 'en']) {
  try {
    await check(lang);
  } catch (error) {
    console.error(lang, error);
    process.exitCode = 1;
  }
}
