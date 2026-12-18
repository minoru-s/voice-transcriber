import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const url = process.argv[2] || 'http://127.0.0.1:4173/';
const origin = new URL(url).origin;
const sample = resolve(process.argv[3] || '/private/tmp/kotonote-samples/ja.wav');
await mkdir('artifacts', {recursive:true});
const browser = await chromium.launch({args: ['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture=' + sample]});
const errors = [];
const unexpected = [];
try {
  const page = await browser.newPage({viewport:{width:390,height:844}});
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', msg => { if(msg.type() === 'error') errors.push(msg.text()); if(msg.type()==='warning') console.log('warning',msg.text()) });
  page.on('request', req => {
    if (req.method() !== 'GET' || new URL(req.url()).origin !== origin) unexpected.push(req.url());
  });
  await page.context().grantPermissions(['microphone','clipboard-read','clipboard-write'], {origin});
  await page.goto(url);
  await page.waitForSelector('#start:enabled');
  await page.evaluate(() => document.fonts.ready);
  for (const width of [390,320,768,1024,1280]){
    await page.setViewportSize({width,height:width <= 390 ? 844 : 800});
    await page.waitForTimeout(140);
    await page.screenshot({path:'artifacts/viewport-' + width + '.png',fullPage:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
  }

  await page.click('#helpBtn');
  await page.keyboard.press('Escape');
  await page.click('#model');
  await page.click('#base');
  await page.click('#start');
  await page.click('#cancel');
  await page.waitForSelector('#start:visible');
  // Simulate a denied request once, without displaying a real permission prompt.
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      delete navigator.mediaDevices.getUserMedia;
      throw new DOMException('No microphone permission', 'NotAllowedError');
    };
  });
  await page.click('#start');
  await page.waitForSelector('#error:visible', { timeout: 120000 });
  console.log('Permission refused:', await page.innerText('#error'));
  assert.match(await page.innerText('#error'), /許可/);

  await page.context().grantPermissions(['microphone','clipboard-read','clipboard-write'], {origin});
  await page.click('#mic');
  await page.waitForSelector('#choices .option');
  if (await page.isVisible('#permit')) await page.click('#permit');
  await page.click('#choices .option:nth-child(2)', {timeout:4000});
  await page.click('#model');
  await page.click('#small');
  await page.click('#start');
  await page.waitForSelector('#pause:visible, #error:visible',{timeout:180000});
  assert.equal(await page.isVisible('#error'),false,await page.innerText('#error'));
  await page.waitForSelector('#rows textarea',{timeout:120000});
  assert.equal(await page.innerText('#state'),'文字起こし中');
  await page.click('#pause');
  const time = await page.innerText('#time');
  await page.waitForTimeout(1400);
  assert.equal(await page.innerText('#time'),time);
  assert.equal(await page.innerText('#state'),'一時停止中');
  await page.waitForSelector('#rows textarea',{timeout:120000});
  console.log('Small:', await page.inputValue('#rows textarea'));
  await page.click('#resume');
  await page.waitForTimeout(4500);
  await page.click('#stop');
  await page.waitForSelector('#start:visible',{timeout:120000});
  assert.ok(await page.locator('#rows textarea').count() >= 2);
  await page.locator('#save[open] #saveReason').filter({ hasText: '保存済み' }).waitFor();
  await page.screenshot({path:'artifacts/prompt.png'});
  await page.click('#later');
  await page.screenshot({path:'artifacts/ja-small.png',fullPage:true});
  await page.locator('#rows textarea').first().fill('編集テスト');
  await page.click('#copy');
  assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes('編集テスト'));
  await page.waitForFunction(()=>document.getElementById('storage').textContent === '保存済み');
  await page.reload();
  await page.waitForSelector('#rows textarea');
  assert.equal(await page.inputValue('#rows textarea'),'編集テスト');
  await page.click('#clear');
  await page.click('#reset .close');
  assert.equal(await page.inputValue('#rows textarea'),'編集テスト');
  await page.click('#clear');
  await page.click('#confirm');
  await page.waitForSelector('#empty:visible');
  await page.reload();
  await page.waitForSelector('#empty');
  assert.equal(await page.locator('#rows textarea').count(),0);
  assert.equal(await page.textContent('#time'),'00:00:00');
  assert.deepEqual(unexpected,[]);
  console.log('No requests outside the origin, GET only');
  assert.deepEqual(errors, []);
  console.log('Checks passed');
} finally {
  await browser.close();
}
