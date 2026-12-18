// Run against the local preview. No microphone, model, real profile or saved files required.
import assert from 'node:assert/strict';
import { text } from 'node:stream/consumers';
import { chromium } from 'playwright';

const url = 'http://127.0.0.1:4173/';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
page.setDefaultTimeout(8000);
await page.addLocatorHandler(page.locator('#install[open]'), () => page.click('#installLater'));
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
await page.route('**/*', route => {
  const request = route.request();
  if (request.url().startsWith(url) && request.method() === 'GET') return route.continue();
  errors.push(request.method() + ' ' + request.url());
  return route.abort();
});

async function migrate(lang, line, title) {
  const draft = {
    model: 'small', lang, duration: 180,
    rows: Array.from({ length: 30 }, (_, i) => ({
      lang, start: i * 6, end: (i + 1) * 6, text: line + ' ' + (i + 1),
    })),
  };
  await page.evaluate(note => sessionStorage.setItem('kotonote.session.v1', JSON.stringify(note)), draft);
  await page.reload();
  await page.locator('#rows textarea').last().waitFor();
  assert.equal(await page.locator('#rows textarea').first().inputValue(), draft.rows[0].text);
  await page.fill('#title', title);
  await page.locator('#history strong').filter({ hasText: title }).waitFor();
}

async function storedNotes() {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('kotonote');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const query = db.transaction('notes').objectStore('notes').getAll();
      query.onerror = () => reject(query.error);
      query.onsuccess = () => resolve(query.result);
      db.close();
    };
  }));
}

async function checkStorage(mode, bytes) {
  await page.evaluate(mode => {
    navigator.storage.estimate = mode === 'missing' ? undefined : async () => {
      if (mode === 'denied') throw new DOMException('Unavailable', 'SecurityError');
      return { usage: 24_000_000, quota: 5_000_000_000 };
    };
  }, mode);
  await page.click(bytes ? '#storageBtn' : '#privacyHint');
  await page.locator('#privacy[open]').waitFor();
  assert.match(await page.innerText('#privacy'), /サーバー/);
  const available = mode === 'available';
  const expectText = (selector, pattern) => page.locator(selector).filter({ hasText: pattern }).waitFor();
  await expectText('#siteUsage', available ? /\b24(?:\.0+)?\s*MB/ : /取得できません/);
  await expectText('#siteQuota', available ? /\b5(?:\.0+)?\s*GB/ : /取得できません/);
  assert.equal(await page.innerText('#historyCount'), bytes ? '（2件）' : '（0件）');
  assert.equal(await page.innerText('#historySize'), bytes ? Math.round(bytes / 100) / 10 + ' KB' : '0 B');
  await page.keyboard.press('Escape');
  await page.locator('#privacy').waitFor({ state: 'hidden' });
}

// Change only the oldest synthetic summary's byte count. Keep both real note
// bodies tiny and exercise the same IndexedDB transaction as a normal edit.
async function simulateUsage(megabytes) {
  const total = megabytes * 1_000_000;
  await page.evaluate(total => new Promise((resolve, reject) => {
    const open = indexedDB.open('kotonote');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('summaries', 'readwrite');
      tx.onabort = () => reject(tx.error);
      tx.oncomplete = () => resolve();
      const store = tx.objectStore('summaries');
      const query = store.getAll();
      query.onsuccess = () => {
        const [old, current] = query.result.sort((a, b) => a.createdAt - b.createdAt);
        store.put({ ...old, bytes: total - current.bytes });
      };
      db.close();
    };
  }), total);
  await page.reload();
  await page.locator('#start:enabled').waitFor();
  const label = megabytes + ' MB / 100 MB';
  assert.equal(await page.innerText('#usageLabel'), label);
  assert.equal(await page.isVisible('#limitWarning'), megabytes >= 80);
  if (megabytes >= 80) assert.ok((await page.innerText('#limitWarning')).includes(label));
  const bars = await page.locator('progress.budget').evaluateAll(nodes => nodes.map(bar => ({
    value: bar.value, max: bar.max, label: bar.getAttribute('aria-valuetext'), near: bar.classList.contains('near'),
  })));
  const expected = { value: total, max: 100_000_000, label, near: megabytes >= 80 };
  assert.deepEqual(bars, [expected, expected]);
}

try {
  await page.goto(url);
  await page.locator('#start:enabled').waitFor();
  await page.locator('#privacyHint').waitFor();
  assert.match(await page.innerText('#privacyHint'), /ブラウザ.*サーバー/s);
  await checkStorage('available', 0);
  const oldTitle = '春の観察記録';
  const currentTitle = '夏の観察記録';
  await migrate('ja', '観察地点では桜の花が咲いていました。🌸', oldTitle);
  await migrate('en', 'We saw a small bird in the cherry tree.', currentTitle);
  const original = await storedNotes();
  assert.equal(original.length, 2);
  const bytes = original.reduce((sum, note) => sum + Buffer.byteLength(JSON.stringify(note)), 0);
  await checkStorage('available', bytes);
  await checkStorage('missing', bytes);
  await checkStorage('denied', bytes);
  console.log('PASS: privacy, UTF-8 history size, decimal usage and quota, unavailable estimates');

  // Fail the second put in a save, after the transcript write has been queued.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name !== 'summaries') return put.apply(this, args);
      IDBObjectStore.prototype.put = put;
      throw new DOMException('Synthetic quota limit', 'QuotaExceededError');
    };
  });
  const input = page.locator('#rows textarea').first();
  const change = '保存に失敗しても書き出せるテキスト';
  await input.fill(change);
  await page.locator('#save[open]').waitFor();
  assert.equal(await page.isVisible('#unsaved'), true);
  assert.match(await page.innerText('#saveError'), /ブラウザの保存容量/);
  assert.match(await page.innerText('#storage'), /未保存/);
  assert.match(await page.innerText('#saveInfo'), /未保存/);
  assert.deepEqual(await storedNotes(), original);
  const [file] = await Promise.all([
    page.waitForEvent('download'), page.click('#save [data-export="text"]'),
  ]);
  assert.equal((await text(await file.createReadStream())).split('\n')[0], change);
  assert.equal(await input.inputValue(), change);
  await input.fill('再保存しました');
  await page.locator('#storage').filter({ hasText: '保存済み' }).waitFor();
  assert.equal(await page.isVisible('#unsaved'), false);
  await page.reload();
  assert.equal(await input.inputValue(), '再保存しました');
  console.log('PASS: quota failure rolls back, opens export with current text, and autosave recovers');

  await simulateUsage(79);
  await simulateUsage(80);
  await simulateUsage(100);
  const before = await storedNotes();
  const current = before.find(note => note.title === currentTitle);
  const pending = '上限を超えた編集も、ほかの記録を整理したあとで自動保存されます。';
  await input.fill(pending);
  await page.locator('#save[open]').waitFor();
  assert.equal(await page.isVisible('#unsaved'), true);
  assert.equal(await page.isVisible('#limitWarning'), false);
  assert.match(await page.innerText('#saveError'), /上限.*100 MB/);
  assert.deepEqual(await storedNotes(), before);
  await page.click('#save .close');
  await page.click('#manageLimit');
  await page.locator('#library[open]').waitFor();
  assert.deepEqual(await page.locator('#records strong').allTextContents(), [oldTitle, currentTitle]);
  const buttons = page.locator('#records button');
  assert.equal(await buttons.count(), 2);
  assert.equal(await buttons.last().isDisabled(), true);
  await buttons.first().click();
  assert.ok((await page.innerText('#resetInfo')).includes(oldTitle));
  await page.click('#confirm');
  await page.locator('#reset').waitFor({ state: 'hidden' });
  assert.deepEqual(await page.locator('#records strong').allTextContents(), [currentTitle]);
  await page.click('#library .close');
  assert.equal(await page.isVisible('#unsaved'), false);
  assert.equal(await page.isVisible('#limitWarning'), false);
  assert.equal(await page.innerText('#storage'), '保存済み');
  assert.equal(await input.inputValue(), pending);
  const remaining = await storedNotes();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, current.id);
  current.rows[0].text = pending;
  assert.deepEqual(remaining[0].rows, current.rows);
  assert.equal(await page.locator('#storageBtn progress').evaluate(bar => bar.value),
    Buffer.byteLength(JSON.stringify(remaining[0])));
  await page.reload();
  assert.equal(await input.inputValue(), pending);
  assert.deepEqual(await page.locator('#history strong').allTextContents(), [currentTitle]);
  assert.deepEqual(errors, []);
  console.log('PASS: warning at 80 MB, cap at 100 MB, oldest-first cleanup retries the pending edit');
} catch (error) {
  console.error('Storage dialog', await page.locator('#privacy').allTextContents(), errors);
  throw error;
} finally {
  await browser.close();
}
