export const HISTORY_LIMIT = 100_000_000;
export const HISTORY_WARNING = 80_000_000;

const sessionKey = 'kotonote.session.v1';
const noteStores = ['notes', 'summaries'];
const jsonBytes = note => new TextEncoder().encode(JSON.stringify(note)).byteLength;
let connection;

function database() {
  if (connection) return connection;
  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open('kotonote', 1);
    let blocked = false;
    request.onupgradeneeded = () => {
      for (const name of noteStores) request.result.createObjectStore(name, { keyPath: 'id' });
      request.result.createObjectStore('migrations');
    };
    request.onblocked = () => {
      blocked = true;
      reject(new Error('ほかのタブで履歴を使用中です。'));
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onclose = db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
  }).catch(error => {
    connection = undefined;
    throw error;
  });
  return connection;
}

// Resolve only after commit, including any quota errors raised after put().
async function transact(stores, mode, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let failure;
    function attempt(operation) {
      try { return operation(); }
      catch (error) {
        failure = error;
        tx.abort();
      }
    }
    // Keep read/modify/write in the active request callback. Preserve an
    // application error or synchronous put failure through the rollback.
    function after(read, update) {
      read.onsuccess = () => attempt(() => update(read.result));
    }
    const request = attempt(() => run(tx, after));
    tx.oncomplete = () => resolve(request?.result);
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('履歴を更新できませんでした。'));
  });
}

// Store small summaries atomically with each note so browsing the library
// never requires loading all transcripts into memory.
function write(tx, note, bytes = jsonBytes(note)) {
  const { rows, ...meta } = note;
  const lines = rows.map(row => row.text.trim()).filter(Boolean);
  const count = lines.reduce((sum, text) => sum + [...text].length, 0);
  const preview = [...lines.join(' ').replace(/\s+/g, ' ')].slice(0, 96).join('');
  tx.objectStore('notes').put(note);
  tx.objectStore('summaries').put({ ...meta, preview, count, bytes });
}

export async function saveNote(note) {
  // The UI may change the current note while IndexedDB is opening.
  const snapshot = structuredClone(note);
  const bytes = jsonBytes(snapshot);
  await transact(noteStores, 'readwrite', (tx, after) => {
    // Other tabs cannot spend the same remaining space between this read
    // and the write. Migrated notes may exceed the limit, so allow reductions.
    after(tx.objectStore('summaries').getAll(), summaries => {
      let previous = 0, others = 0;
      for (const item of summaries) {
        if (item.id === snapshot.id) previous = item.bytes;
        else others += item.bytes;
      }
      if (bytes > previous && others + bytes > HISTORY_LIMIT) {
        throw new DOMException('文字起こし履歴の保存上限を超えています。', 'HistoryLimitError');
      }
      write(tx, snapshot, bytes);
    });
  });
}

export async function getNote(id) {
  return transact('notes', 'readonly', tx => tx.objectStore('notes').get(id));
}

export async function listNotes() {
  const notes = await transact('summaries', 'readonly', tx => tx.objectStore('summaries').getAll());
  return notes.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt);
}

export async function deleteNote(id) {
  await transact(noteStores, 'readwrite', tx => {
    for (const name of noteStores) tx.objectStore(name).delete(id);
  });
}

export async function migrateSession() {
  const raw = sessionStorage.getItem(sessionKey);
  if (!raw) return null;
  let draft;
  try { draft = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(draft?.rows) || !Number.isFinite(draft.duration) ||
      !draft.rows.every(row => typeof row?.text === 'string' &&
        Number.isFinite(row.start) && Number.isFinite(row.end)) ||
      !draft.rows.some(row => row.text.trim())) return null;

  // A duplicated tab can keep its own copy of v1 even after a note is
  // deleted. Keep only a digest as a receipt, never the original text.
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw));
  let imported = null;
  await transact([...noteStores, 'migrations'], 'readwrite', (tx, after) => {
    const receipts = tx.objectStore('migrations');
    after(receipts.get(digest), exists => {
      if (exists) return;
      const now = Date.now();
      imported = crypto.randomUUID();
      const lang = draft.lang === 'en' ? 'en' : 'ja';
      write(tx, {
        id: imported, title: '以前の文字起こし', createdAt: now, updatedAt: now,
        lang, model: draft.model === 'small' ? 'small' : 'base',
        duration: Math.max(draft.duration, draft.rows.at(-1).end),
        rows: draft.rows.map(row => ({
          start: row.start, end: row.end, text: row.text, lang: row.lang ?? lang,
        })),
      });
      receipts.put(true, digest);
    });
  });
  if (sessionStorage.getItem(sessionKey) === raw) sessionStorage.removeItem(sessionKey);
  return imported;
}
