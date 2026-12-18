// Start the local preview first. This runs in an isolated, temporary browser profile.
// Both transcripts are synthetic. No audio, microphone permission or model is needed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = 'http://127.0.0.1:4173/';
const historySelector = '#history button[data-id]';
const longTitle = '野鳥観察会の振り返り';
const shortTitle = '星空観察の準備';
const longNote = {
  model: 'base', lang: 'ja', duration: 5400,
  rows: Array.from({ length: 650 }, (_, i) => ({
    start: i * 5400 / 650,
    end: (i + 1) * 5400 / 650,
    lang: 'ja',
    text: '観察地点 ' + (i + 1) + ' では、木の枝に小さな鳥がとまっていました。',
  })),
};
const shortNote = {
  model: 'small', lang: 'en', duration: 13,
  rows: [
    { start: 0, end: 6, lang: 'en', text: 'Bring a telescope to the hill.' },
    { start: 7, end: 13, lang: 'en', text: 'The sky should be clear tonight.' },
  ],
};
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 960 } });
const errors = [];
context.on('page', page => {
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
});
await context.route('**/*', route => {
  const request = route.request();
  if (request.url().startsWith(url) && request.method() === 'GET') return route.continue();
  errors.push(request.method() + ' ' + request.url());
  return route.abort();
});

let page;
async function freshTab() {
  page = await context.newPage();
  await page.goto(url);
  await expectBlank();
}

async function expectBlank() {
  await page.locator('#empty').waitFor();
  assert.equal(await page.locator('#rows textarea').count(), 0);
  assert.equal((await page.textContent('#time')).trim(), '00:00:00');
  assert.equal(await page.isVisible('#time'), false);
  assert.equal(await page.isVisible('#wave'), false);
  assert.equal(await page.getAttribute('#title', 'placeholder'), '新しい文字起こし');
  assert.equal(await page.innerText('#start'), '文字起こしを開始');
  assert.match(await page.innerText('#privacyHint'), /音声は保存せず/);
}

async function expectHistory(...titles) {
  await page.waitForFunction(({ selector, titles }) => {
    const buttons = [...document.querySelectorAll(selector)].filter(button => button.getClientRects().length);
    return buttons.length === titles.length && titles.every(title => buttons.some(b => b.textContent.includes(title)));
  }, { selector: historySelector, titles });
}

async function expectNote(note, title) {
  await page.waitForFunction(count => document.querySelectorAll('#rows textarea').length === count, note.rows.length);
  const lines = await page.locator('#rows textarea').evaluateAll(nodes => nodes.map(node => node.value));
  assert.deepEqual(lines, note.rows.map(row => row.text));
  assert.equal((await page.textContent('#time')).trim(), note === longNote ? '01:30:00' : '00:00:13');
  if (title) assert.equal(await page.inputValue('#title'), title);
  assert.equal(await page.isVisible('#empty'), false);
}

async function migrate(note, title) {
  await page.evaluate(draft => {
    sessionStorage.setItem('kotonote.session.v1', JSON.stringify(draft));
  }, note);
  await page.reload();
  await expectNote(note);
  await page.fill('#title', title);
  await page.locator('#title').blur();
  await page.locator(historySelector).filter({ hasText: title }).waitFor();
}

async function selectNote(note, title) {
  await page.locator(historySelector).filter({ hasText: title }).click();
  await expectNote(note, title);
}

try {
  await freshTab();
  await migrate(longNote, longTitle);
  await expectHistory(longTitle);
  await page.reload();
  await expectNote(longNote, longTitle);
  await expectHistory(longTitle);
  assert.equal(await page.innerText('#start'), 'ここに追記');
  assert.equal(await page.innerText('#newNote'), '新しい文字起こし');
  console.log('PASS: migrated all 650 lines and restored the selected 90-minute note on reload');

  await page.click('#newNote');
  await expectBlank();
  await expectHistory(longTitle);
  await selectNote(longNote, longTitle);
  await page.close();

  // Simulate a second, independent old tab with its own sessionStorage.
  await freshTab();
  await expectHistory(longTitle);
  await migrate(shortNote, shortTitle);
  await expectHistory(longTitle, shortTitle);
  await page.close();

  await freshTab();
  await expectHistory(longTitle, shortTitle);
  await page.fill('#search', '野鳥');
  await expectHistory(longTitle);
  await page.fill('#search', '星空');
  await expectHistory(shortTitle);
  await page.fill('#search', '');
  await expectHistory(longTitle, shortTitle);
  await selectNote(shortNote, shortTitle);
  await selectNote(longNote, longTitle);
  await page.reload();
  await expectNote(longNote, longTitle);
  await expectHistory(longTitle, shortTitle);
  console.log('PASS: two independent notes, search, blank new tabs and restored selection');

  await page.click('#clear');
  await page.click('#confirm');
  await expectBlank();
  await expectHistory(shortTitle);
  await page.reload();
  await expectBlank();
  await expectHistory(shortTitle);
  await selectNote(shortNote, shortTitle);
  // Simulate the title generated by the old UI, then a custom title with
  // the same suffix. Only the former should get the updated display label.
  const stamp = await page.locator('#history time').innerText();
  await page.fill('#title', stamp + ' の録音');
  await expectHistory('文字起こし ' + stamp);
  await page.reload();
  await expectNote(shortNote, '文字起こし ' + stamp);
  await page.fill('#title', '講義の録音について');
  await expectHistory('講義の録音について');
  await page.reload();
  await expectNote(shortNote, '講義の録音について');
  assert.deepEqual(errors, []);
  console.log('PASS: deletion persisted and left the other transcript intact');
} catch (error) {
  console.error('Browser errors', errors);
  if (page && !page.isClosed()) {
    console.error('History', await page.locator(historySelector).allTextContents());
    console.error('Row count', await page.locator('#rows textarea').count());
  }
  throw error;
} finally {
  await browser.close();
}
