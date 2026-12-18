import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const source = await readFile(new URL('../src/library.js', import.meta.url), 'utf8');
// Use a tiny budget only on synthetic limit-test origins.
const cap = 2048;
const limited = source.replace('100_000_000', String(cap));
const sessionKey = 'kotonote.session.v1';
const draft = {
  lang: 'en', model: 'small', duration: 3.25,
  rows: [
    { start: 0, end: 1.2, lang: 'ja', text: ' 記録🎤 ' },
    { start: 1.2, end: 3.25, lang: 'en', text: 'test' },
  ],
};

function sizedNote(bytes) {
  const note = { ...structuredClone(draft), id: crypto.randomUUID(), title: '上限', createdAt: 1, updatedAt: 1 };
  note.rows[0].text += 'a'.repeat(bytes - Buffer.byteLength(JSON.stringify(note)));
  return note;
}

const saveResult = (page, note) => page.evaluate(n =>
  lib.saveNote(n).then(() => 'saved', error => error.name), note);

test('library in Chromium with an isolated, synthetic origin', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  // Intercept all requests. No server, existing browser profile or real notes.
  await context.route('**/*', route => route.request().url().endsWith('/library.js')
    ? route.fulfill({ contentType: 'text/javascript', body: route.request().url().startsWith('https://limit-') ? limited : source })
    : route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  async function open(scope) {
    const page = await context.newPage();
    await page.goto('https://' + scope + '.kotonote.test/');
    await page.evaluate(async () => { window.lib = await import('/library.js'); });
    return page;
  }

  await t.test('persists snapshots, lists summaries newest first, updates and deletes', async () => {
    const first = await open('edits');
    assert.deepEqual(await first.evaluate(() => [lib.HISTORY_LIMIT, lib.HISTORY_WARNING]), [100_000_000, 80_000_000]);
    const a = { ...draft, id: crypto.randomUUID(), title: '会議', createdAt: 10, updatedAt: 10 };
    const b = { ...structuredClone(a), id: crypto.randomUUID(), title: '議論', createdAt: 20, updatedAt: 20 };
    await first.evaluate(async ([a, b]) => {
      const pending = lib.saveNote(a);
      a.rows[0].text = '変更後';
      await Promise.all([pending, lib.saveNote(b)]);
    }, [a, b]);
    await first.close();
    const page = await open('edits');
    assert.deepEqual(await page.evaluate(id => lib.getNote(id), a.id), a);
    const { rows, ...metadata } = b;
    const list = await page.evaluate(() => lib.listNotes());
    assert.deepEqual(list.map(n => n.id), [b.id, a.id]);
    assert.deepEqual(list[0], { ...metadata, preview: '記録🎤 test', count: 7, bytes: Buffer.byteLength(JSON.stringify(b)) });
    await page.evaluate(note => lib.saveNote(note), {
      ...a, updatedAt: 30, rows: [{ ...rows[0], text: 'あ'.repeat(400) }],
    });
    const updated = await page.evaluate(() => lib.listNotes());
    assert.deepEqual(updated.map(n => n.id), [a.id, b.id]);
    assert.equal(updated[0].count, 400);
    assert.equal(updated[0].preview.length, 96);
    await page.evaluate(ids => Promise.all(ids.map(lib.deleteNote)), [a.id, b.id]);
    assert.equal(await page.evaluate(id => lib.getNote(id), a.id), undefined);
    assert.deepEqual(await page.evaluate(() => lib.listNotes()), []);
    await page.close();
  });

  await t.test('counts UTF-8 bytes across all notes, allows the exact limit and rejects one extra byte', async () => {
    const page = await open('limit-exact');
    const a = sizedNote(1000);
    const b = sizedNote(cap - 1000);
    assert.equal(await saveResult(page, a), 'saved');
    assert.equal(await saveResult(page, b), 'saved');
    const larger = { ...a, title: a.title + '!' };
    assert.equal(await saveResult(page, larger), 'HistoryLimitError');
    assert.deepEqual(await page.evaluate(id => lib.getNote(id), a.id), a);
    assert.equal(await page.evaluate(async () =>
      (await lib.listNotes()).reduce((sum, item) => sum + item.bytes, 0)), cap);
    await page.evaluate(id => lib.deleteNote(id), b.id);
    assert.equal(await saveResult(page, larger), 'saved');
    await page.close();
  });

  await t.test('two tabs cannot both spend the same remaining space', async () => {
    const pages = await Promise.all([open('limit-race'), open('limit-race')]);
    const results = await Promise.all(pages.map(page => saveResult(page, sizedNote(cap / 2 + 1))));
    assert.deepEqual(results.sort(), ['HistoryLimitError', 'saved']);
    assert.equal(await pages[0].evaluate(async () => (await lib.listNotes()).length), 1);
    await Promise.all(pages.map(page => page.close()));
  });

  await t.test('oversized migration is preserved and can be edited down or deleted', async () => {
    const page = await open('limit-migration');
    const legacy = { ...draft, rows: sizedNote(cap + 200).rows };
    const imported = await page.evaluate(async ([key, old]) => {
      sessionStorage.setItem(key, JSON.stringify(old));
      return lib.getNote(await lib.migrateSession());
    }, [sessionKey, legacy]);
    assert.deepEqual(imported.rows, legacy.rows);
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionKey), null);
    const smaller = { ...imported, title: '縮小' };
    assert.ok(Buffer.byteLength(JSON.stringify(smaller)) > cap);
    assert.equal(await saveResult(page, smaller), 'saved');
    assert.equal(await saveResult(page, { ...smaller, title: '同量' }), 'saved');
    assert.equal(await saveResult(page, imported), 'HistoryLimitError');
    await page.evaluate(id => lib.deleteNote(id), imported.id);
    assert.deepEqual(await page.evaluate(() => lib.listNotes()), []);
    await page.close();
  });

  await t.test('migration handles duplicate tabs and never resurrects deleted records', async () => {
    const pages = await Promise.all([open('migration'), open('migration')]);
    const migrate = page => page.evaluate(([key, draft]) => {
      sessionStorage.setItem(key, JSON.stringify(draft));
      return lib.migrateSession();
    }, [sessionKey, draft]);
    const ids = await Promise.all(pages.map(migrate));
    assert.equal(ids.filter(Boolean).length, 1);
    const id = ids.find(Boolean);
    for (const page of pages) {
      assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionKey), null);
      assert.deepEqual(await page.evaluate(async id => (await lib.getNote(id)).rows, id), draft.rows);
    }
    await pages[0].evaluate(id => lib.deleteNote(id), id);
    assert.equal(await migrate(pages[1]), null);
    assert.deepEqual(await pages[0].evaluate(() => lib.listNotes()), []);
    await Promise.all(pages.map(page => page.close()));
  });

  await t.test('failed commits leave the original session intact for retry', async () => {
    const page = await open('retry');
    const raw = JSON.stringify({ ...draft, duration: 5 });
    await assert.rejects(page.evaluate(([key, raw]) => {
      sessionStorage.setItem(key, raw);
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        const request = put.apply(this, args);
        request.onsuccess = () => this.transaction.abort();
        return request;
      };
      return lib.migrateSession();
    }, [sessionKey, raw]));
    assert.equal(await page.evaluate(key => sessionStorage.getItem(key), sessionKey), raw);
    assert.deepEqual(await page.evaluate(() => lib.listNotes()), []);
    await page.reload();
    assert.ok(await page.evaluate(async () => (await import('/library.js')).migrateSession()));
    await page.close();
  });
});
