import './style.css';
import {
  Check, CircleHelp, CircleAlert, Mic, Pause, Play, Square, LoaderCircle, ChevronDown,
  Cpu, FileText, Copy, Download, Trash2, LockKeyhole, X, Clock3, Captions,
  PanelLeft, Search, SquarePen, Share, Globe, ArrowDown, createIcons, createElement,
} from 'lucide';
import { createCapture } from './capture.js';
import { prepare, transcribe, dispose } from './engine.js';
import { clock, format, download } from './format.js';
import { waveform } from './wave.js';
import { saveNote, getNote, listNotes, deleteNote, migrateSession, HISTORY_LIMIT, HISTORY_WARNING } from './library.js';
import { setupInstall } from './install.js';

const $ = id => document.getElementById(id);
const show = (id, visible) => { $(id).hidden = !visible; };
createIcons({ icons: {
  Check, CircleHelp, CircleAlert, Mic, Pause, Play, Square, LoaderCircle, ChevronDown,
  Cpu, FileText, Copy, Download, Trash2, LockKeyhole, X, Clock3, Captions, PanelLeft,
  Search, SquarePen, Share, Globe, ArrowDown,
}, attrs: {'aria-hidden':'true'} });
const wave = waveform($('wave'));
const modelNames = { base: 'Whisper Base', small: 'Whisper Small', turbo: 'Large v3 Turbo' };
const modelSizes = { base: '95 MB', small: '267 MB', turbo: '1.1 GB' };
const currentKey = 'kotonote.current.v2';
const prefKey = 'kotonote.preferences.v2';
const narrow = matchMedia('(max-width: 820px)');
const labels = {
  idle: '待機中', loading: 'モデルを準備中', requesting: 'マイクの許可を確認中',
  recording: '文字起こし中', paused: '一時停止中', stopping: '最後の発話を処理中',
};
let notification, phase = 'idle', capture, controller, timer, elapsedSince, offset;
let deviceId = '', micName = '内蔵マイク優先', lastEnd = 0, errorDuringRecognition = false;
let note, summaries = [], switching = false, asyncSave = Promise.resolve(), dirty = false, revision = 0;
const queue = [];
const warningSeconds = 150 * 60, stopSeconds = 180 * 60;
const pageTitle = document.title;
let guardStart = 0;
let promptAfterStop = false;
const installReady = setupInstall(notify);
function notify(text) {
  $('toast').textContent = text;
  show('toast', true);
  clearTimeout(notification);
  notification = setTimeout(() => show('toast', false), 3200);
}
function warn(text) {
  $('error').querySelector('span').textContent = text;
  show('error', !!text);
}
function fresh() {
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem(prefKey)); } catch {}
  const now = Date.now();
  return {
    id: crypto.randomUUID(), title: '', createdAt: now, updatedAt: now,
    lang: prefs?.lang === 'en' ? 'en' : 'ja',
    model: Object.hasOwn(modelNames, prefs?.model) ? prefs.model : 'small',
    rows: [], duration: 0,
  };
}
function rememberPreferences() {
  const { lang, model } = note;
  try { localStorage.setItem(prefKey, JSON.stringify({ lang, model })); } catch {}
}
function rememberSelection(id) {
  try {
    if (id) sessionStorage.setItem(currentKey, id);
    else sessionStorage.removeItem(currentKey);
  } catch {}
}
const dateTime = new Intl.DateTimeFormat('ja-JP',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const fullDate = new Intl.DateTimeFormat('ja-JP',{year:'numeric',month:'long',day:'numeric',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function displayTitle(record) {
  const stamp = dateTime.format(record.createdAt);
  // Only relabel the exact auto-generated title from the previous release.
  if (!record.title.trim() || record.title === stamp + ' の録音') return '文字起こし ' + stamp;
  return record.title;
}
function sidebar(open) {
  $('shell').classList.toggle('with-sidebar', open);
  $('sidebar').inert = !open;
  $('main').inert = narrow.matches && open;
  $('sidebarToggle').setAttribute('aria-expanded', String(open));
  if (narrow.matches && open) $('hideSidebar').focus();
}
sidebar(!narrow.matches);
narrow.onchange = () => sidebar(!narrow.matches);
$('sidebarToggle').onclick = () => sidebar(true);
$('hideSidebar').onclick = $('shade').onclick = () => sidebar(false);
window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && narrow.matches && !$('sidebar').inert && !document.querySelector('dialog[open]')) sidebar(false);
});

function updateBudget(saved) {
  const bytes = saved?.reduce((sum, item) => sum + item.bytes, 0);
  const valid = Number.isFinite(bytes);
  const label = valid ? formatBytes(bytes) + ' / ' + formatBytes(HISTORY_LIMIT) : '容量を取得できません';
  $('usageLabel').textContent = label;
  $('historyCount').textContent = saved ? '（' + saved.length + '件）' : '';
  $('historySize').textContent = formatBytes(bytes);
  for (const bar of document.querySelectorAll('.budget')) {
    bar.max = HISTORY_LIMIT;
    bar.value = valid ? bytes : 0;
    bar.hidden = !valid;
    bar.setAttribute('aria-valuetext', label);
    bar.classList.toggle('near', bytes >= HISTORY_WARNING);
  }
  show('limitWarning', bytes >= HISTORY_WARNING && $('unsaved').hidden);
  $('limitWarning').querySelector('span').textContent = '履歴を' + label +
    ' 使用中です。必要な文字起こしを書き出し、不要な履歴を削除してください。';
}
function renderHistory() {
  updateBudget(summaries);
  const term = $('search').value.trim().toLocaleLowerCase();
  const results = summaries.filter(item =>
    (displayTitle(item) + ' ' + item.preview).toLocaleLowerCase().includes(term));
  $('history').replaceChildren();
  $('total').textContent = results.length;
  $('noHistory').textContent = term ? '一致する文字起こしがありません' : '履歴はまだありません';
  show('noHistory', !results.length);
  for (const item of results) {
    const button = document.createElement('button');
    button.dataset.id = item.id;
    button.setAttribute('aria-current', String(item.id === note?.id));
    button.disabled = phase !== 'idle';
    const title = document.createElement('strong');
    const date = document.createElement('time');
    const length = document.createElement('span');
    const preview = document.createElement('small');
    title.textContent = displayTitle(item);
    date.textContent = dateTime.format(item.createdAt);
    length.textContent = clock(item.duration);
    preview.textContent = item.preview || 'テキストなし';
    button.append(title, date, length, preview);
    button.onclick = () => switchNote(item.id);
    $('history').append(button);
  }
}
async function refreshHistory() {
  summaries = await listNotes();
  renderHistory();
}
$('search').oninput = renderHistory;
window.addEventListener('focus', () => {
  if (note && phase === 'idle') refreshHistory().catch(() => {});
});

// Only one transaction at a time. A late completion may not mark newer text
// as saved or let a different note inherit this one’s timestamps.
function persist() {
  if (!note.rows.length) return;
  dirty = true;
  const ticket = ++revision;
  note.updatedAt = Date.now();
  const snapshot = structuredClone(note);
  snapshot.duration = Math.max(duration(), lastEnd);
  $('storage').textContent = '保存中…';
  asyncSave = asyncSave.then(async () => {
    if (ticket !== revision) return;
    try {
      await saveNote(snapshot);
      if (ticket !== revision) return;
      rememberSelection(snapshot.id);
      dirty = false;
      $('storage').textContent = '保存済み';
      show('unsaved', false);
      if ($('save').open) updateExportStatus();
      await refreshHistory().catch(() => {});
    } catch (error) {
      if (ticket !== revision) return;
      $('storage').textContent = '未保存';
      const reason = error.name === 'HistoryLimitError' ? '履歴の上限（100 MB）を超えます。'
        : error.name === 'QuotaExceededError' ? 'ブラウザの保存容量が不足しています。' : '自動保存できません。';
      $('saveError').textContent = reason + '閉じる前に書き出してください。';
      show('limitWarning', false);
      show('unsaved', true);
      if ($('save').open) updateExportStatus();
      else if (phase === 'idle' && !$('download').disabled && !document.querySelector('dialog[open]')) exportDialog(true);
    }
  });
}
async function switchNote(id) {
  if (phase !== 'idle' || switching) return;
  switching = true;
  try {
    await asyncSave;
    if (dirty && !confirm('未保存の変更があります。書き出さずに移動しますか？')) return;
    const found = id && await getNote(id);
    if (id && !found) {
      warn('この文字起こしは見つかりません。履歴を更新しました。');
      await refreshHistory();
      return;
    }
    if (narrow.matches) sidebar(false);
    warn('');
    $('search').value = '';
    openNote(found || fresh());
  } catch { warn('文字起こしを開けませんでした。ブラウザのサイトデータ設定をご確認ください。'); }
  finally { switching = false; }
}
function openNote(record) {
  note = record;
  revision++;
  dirty = false;
  lastEnd = offset = note.duration;
  rememberSelection(note.rows.length ? note.id : null);
  $('rows').replaceChildren();
  $('title').value = note.rows.length ? displayTitle(note) : note.title;
  $('date').textContent = fullDate.format(note.createdAt);
  $('storage').textContent = note.rows.length ? '保存済み' : '';
  show('unsaved', false);
  for (const row of note.rows) addRow(row, true);
  tick();
  render('idle');
  resizeRows();
  $('text').scrollTop = 0;
  renderHistory();
}
$('newNote').onclick = () => switchNote(null);
$('title').oninput = () => {
  note.title = $('title').value;
  persist();
};
$('title').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) $('title').blur(); };
$('title').onblur = () => {
  if (!note || note.title.trim() || !note.rows.length) return;
  note.title = $('title').value = displayTitle(note);
  persist();
};

function renderActions() {
  const count = note.rows.reduce((sum, row) => sum + [...row.text.trim()].length, 0);
  $('count').textContent = count.toLocaleString('ja-JP') + ' 文字';
  $('copy').disabled = $('download').disabled = $('export').disabled = !count;
  $('clear').disabled = phase !== 'idle' || !note.rows.length;
  show('hint', !note.rows.length && !queue.length);
  show('pending', queue.length);
  $('pending').textContent = queue.length ? '文字起こし中…  残り ' + queue.length + ' 件' : '';
}
function render(next) {
  phase = next;
  const idle = phase === 'idle';
  const opening = phase === 'loading' || phase === 'requesting';
  const hasRows = note.rows.length > 0;
  const view = idle ? (hasRows ? 'saved' : 'draft') : opening && !hasRows ? 'draft' : 'active';
  document.body.dataset.state = phase;
  document.body.dataset.view = view;
  $('state').textContent = labels[phase];
  show('empty', view === 'draft');
  show('text', view !== 'draft');
  show('start', idle);
  show('pause', phase === 'recording');
  show('stop', phase === 'recording' || phase === 'paused');
  show('resume', phase === 'paused');
  show('cancel', opening);
  show('processing', phase === 'stopping');
  show('export', view === 'saved');
  show('settings', idle);
  show('progress', phase === 'loading');
  $('progress').value = 0;
  $('start').disabled = false;
  $('newNote').disabled = !idle;
  $('sidebarToggle').disabled = !idle && narrow.matches;
  for (const id of ['ja','en','base','small','turbo']) {
    $(id).setAttribute('aria-pressed', String(note.lang === id || note.model === id));
  }
  $('language').querySelector('span').textContent = note.lang === 'ja' ? '日本語' : 'English';
  $('model').querySelector('span').textContent = modelNames[note.model];
  const micLabel = capture?.label || micName;
  $('mic').querySelector('span').textContent = $('mic').title = micLabel;
  $('start').querySelector('span').textContent = hasRows ? 'ここに追記' : '文字起こしを開始';
  $('start').title = hasRows ? '話した内容をこの本文の末尾に追加します' : '初回読み込み 約' + modelSizes[note.model];
  $('notice').textContent = '初回は約1.1 GBを読み込みます。長い講義や会議にはSmallをおすすめします。';
  show('notice', note.model === 'turbo' && view === 'draft' && idle);
  show('jump', false);
  renderActions();
  renderHistory();
  if (view !== 'active') wave(null);
}
function fit(input) {
  if (CSS.supports('field-sizing:content')) return;
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 2 + 'px';
}
function resizeRows() {
  if (CSS.supports('field-sizing:content')) return;
  const inputs = [...$('rows').querySelectorAll('textarea')];
  for (const input of inputs) input.style.height = 'auto';
  const sizes = inputs.map(input => input.scrollHeight);
  inputs.forEach((input,i) => input.style.height = sizes[i] + 2 + 'px');
}
function atEnd() {
  const list = $('text');
  return list.scrollHeight - list.clientHeight - list.scrollTop < 85;
}
function scrollToEnd() {
  $('text').scrollTop = $('text').scrollHeight;
  show('jump', false);
}
$('jump').onclick = scrollToEnd;
$('text').onscroll = () => show('jump', phase !== 'idle' && !atEnd());
function addRow(row, restoring = false) {
  const list = $('rows');
  const follow = !restoring && atEnd() && !list.contains(document.activeElement);
  const wrap = document.createElement('div');
  wrap.className = 'entry';
  const time = document.createElement('time');
  time.textContent = clock(row.start);
  const input = document.createElement('textarea');
  input.setAttribute('aria-label', time.textContent + ' の文字起こしを編集');
  input.rows = 1;
  input.lang = row.lang;
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.value = row.text;
  input.oninput = () => {
    row.text = input.value;
    fit(input);
    renderActions();
    persist();
  };
  wrap.append(time, input);
  list.append(wrap);
  if (!restoring) fit(input);
  if (follow) scrollToEnd();
}
let previousWidth = 0;
new ResizeObserver(([entry]) => {
  if (entry.contentRect.width === previousWidth) return;
  previousWidth = entry.contentRect.width;
  resizeRows();
}).observe($('text'));

function duration() {
  return note.duration + (elapsedSince == null ? 0 : (performance.now() - elapsedSince) / 1000);
}
function hideDurationWarning() {
  show('durationWarning', false);
  document.title = pageTitle;
}
function stopAtLimit() {
  if (!capture || phase === 'stopping') return;
  warn('180分が経過したため、文字起こしを自動停止しました。');
  void stop();
}
function checkDuration() {
  if (phase !== 'recording' || elapsedSince == null) return;
  const elapsed = duration() - guardStart;
  if (elapsed >= stopSeconds) return stopAtLimit();
  if (elapsed < warningSeconds) return;
  if ($('durationWarning').hidden) {
    show('durationWarning', true);
    document.title = '文字起こしを続けますか？ — Kotonote';
  }
  $('remaining').textContent = clock(Math.ceil(stopSeconds - elapsed)).slice(3);
}
$('extend').onclick = () => {
  if (!capture || !['recording','paused'].includes(phase)) return;
  if (duration() - guardStart >= stopSeconds) return stopAtLimit();
  guardStart = duration();
  capture.extend();
  hideDurationWarning();
  notify('150分後にもう一度お知らせします');
};
$('endNow').onclick = () => stop(true);
document.addEventListener('visibilitychange', checkDuration);
function tick() {
  const text = clock(duration());
  if (text !== $('time').textContent) $('time').textContent = text;
  checkDuration();
}
function runTimer() {
  elapsedSince = performance.now();
  timer = setInterval(tick, 200);
}
function freeze() {
  note.duration = Math.max(duration(), lastEnd);
  elapsedSince = null;
  clearInterval(timer);
  tick();
}
async function processQueue() {
  while (queue.length) {
    const { audio, start, end, lang } = queue[0];
    try {
      const text = await transcribe(audio, lang);
      if (text) {
        const row = { text, start, end, lang };
        note.rows.push(row);
        addRow(row);
        persist();
      }
      queue.shift();
    } catch {
      errorDuringRecognition = true;
      queue.length = 0;
      dispose();
      warn('一部の音声を認識できませんでした。ほかのタブを閉じるか、Whisper Base に切り替えてもう一度お話しください。');
      if (phase !== 'stopping') void stop();
    }
    renderActions();
  }
  if (phase === 'stopping' && !capture) finish();
}
function enqueue(audio, start, end) {
  if (errorDuringRecognition) return;
  lastEnd = offset + end;
  queue.push({ audio, start: offset + start, end: lastEnd, lang: note.lang });
  renderActions();
  if (queue.length === 1) void processQueue();
  if (queue.length >= 40 && phase === 'recording') {
    pause();
    warn('認識が追いつかないためマイク入力を一時停止しました。残り件数が減ったら再開できます。');
  }
}

function micError(err) {
  switch (err.name) {
    case 'SecurityError':
    case 'NotAllowedError': return 'マイクが許可されていません。ブラウザのサイト設定とパソコンのプライバシー設定でマイクを許可してください。';
    case 'NotFoundError':
    case 'OverconstrainedError': return 'マイクが見つかりません。入力マイクを選び直してください。';
    case 'NotReadableError': return 'マイクを開けません。ほかのアプリでの使用を終了してからお試しください。';
    default: return 'マイクを開始できません。マイクの使用を許可し、HTTPSで開いた最新版のChromeまたはEdgeでお試しください。';
  }
}

async function start() {
  if (phase !== 'idle' || switching) return;
  if (!note.rows.length) {
    note.createdAt = Date.now();
    $('date').textContent = fullDate.format(note.createdAt);
    note.duration = lastEnd = 0;
    tick();
  }
  warn('');
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
    warn(micError({}));
    return;
  }
  const session = controller = new AbortController();
  errorDuringRecognition = false;
  render('loading');
  try {
    await prepare(note.model, percent => {
      $('progress').value = percent;
      $('state').textContent = percent >= 98 ? '音声認識を準備中…' :
        'モデルを読み込み中　' + percent + '%';
    });
    if (session.signal.aborted) return;
    render('requesting');
    guardStart = offset = lastEnd = note.duration;
    capture = await createCapture({
      deviceId, signal: session.signal, onChunk: enqueue, onLevel: wave,
      limitSeconds: stopSeconds, onTimeout: stopAtLimit,
      onEnded: err => { warn(err.message); void stop(); },
    });
    if (session.signal.aborted) return;
    if (!note.title.trim()) note.title = $('title').value = displayTitle(note);
    wave(null);
    runTimer();
    render('recording');
    scrollToEnd();
  } catch (err) {
    if (session.signal.aborted) return;
    dispose();
    if (phase === 'loading') {
      warn('モデルを読み込めませんでした。通信と空きメモリを確認し、もう一度お試しください。');
    } else {
      warn(micError(err));
    }
    render('idle');
  }
}

function pause() {
  capture.pause();
  freeze();
  persist();
  render('paused');
}
function resume() {
  capture.resume();
  runTimer();
  render('recording');
}
function finish() {
  dispose();
  freeze();
  persist();
  render('idle');
  if (promptAfterStop && !$('download').disabled) exportDialog(true);
  promptAfterStop = false;
  if (!note.rows.length) {
    note.duration = lastEnd = 0;
    tick();
    if (note.title === displayTitle({...note, title:''})) note.title = $('title').value = '';
  }
  if (lastEnd === offset && $('error').hidden) notify('発話を検出できませんでした。マイクと入力音量をご確認ください。');
}
async function stop(manual = false) {
  if (!capture || phase === 'stopping') return;
  promptAfterStop = manual;
  hideDurationWarning();
  freeze();
  render('stopping');
  await capture.stop();
  capture = null;
  if (!queue.length) finish();
}

$('start').onclick = start;
$('pause').onclick = pause;
$('resume').onclick = resume;
$('stop').onclick = () => stop(true);
$('cancel').onclick = () => {
  controller.abort();
  dispose();
  render('idle');
};


$('language').onclick = () => $('langs').showModal();
for (const lang of ['ja','en']) {
  $(lang).onclick = () => {
    note.lang = lang;
    rememberPreferences();
    $('langs').close();
    render('idle');
  };
}
$('model').onclick = () => $('models').showModal();
for (const model of Object.keys(modelNames)) {
  $(model).onclick = () => {
    if (model !== note.model) dispose();
    note.model = model;
    rememberPreferences();
    $('models').close();
    render('idle');
  };
}
async function listDevices() {
  const devices = await navigator.mediaDevices?.enumerateDevices() || [];
  const mics = devices.filter(d => d.kind === 'audioinput' && d.deviceId && d.label);
  $('choices').replaceChildren();
  for (const mic of [{deviceId: '', label: '内蔵マイク優先'}, ...mics]) {
    const b = document.createElement('button');
    b.className = 'option';
    b.setAttribute('aria-pressed', String(deviceId === mic.deviceId));
    b.textContent = mic.label;
    if (deviceId === mic.deviceId) b.append(createElement(Check));
    b.onclick = () => {
      deviceId = mic.deviceId;
      micName = mic.label;
      render('idle');
      $('devices').close();
    };
    $('choices').append(b);
  }
  $('micInfo').textContent = mics.length ? '' : 'マイクの使用を許可すると、ほかの入力機器も選べます。';
  show('permit', !mics.length);
}
$('mic').onclick = async () => {
  $('devices').showModal();
  try { await listDevices(); } catch (err) { $('micInfo').textContent = micError(err); }
};
$('permit').onclick = async () => {
  $('permit').disabled = true;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if ($('devices').open) await listDevices();
  } catch (err) { $('micInfo').textContent = micError(err); }
  finally {
    stream?.getTracks().forEach(track => track.stop());
    $('permit').disabled = false;
  }
};


function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '取得できません';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (bytes >= 1000 && i < units.length - 1) {
    bytes /= 1000;
    i++;
  }
  return bytes.toLocaleString('ja-JP', { maximumFractionDigits: 1 }) + ' ' + units[i];
}
async function showStorage() {
  if (!$('privacy').open) $('privacy').showModal();
  $('historyCount').textContent = '';
  $('historySize').textContent = '計算中…';
  $('siteQuota').textContent = $('siteUsage').textContent = '確認中…';
  await asyncSave;
  try {
    await refreshHistory();
  } catch {
    updateBudget(null);
  }
  try {
    const estimate = await navigator.storage.estimate();
    $('siteQuota').textContent = formatBytes(estimate.quota);
    $('siteUsage').textContent = formatBytes(estimate.usage);
  } catch {
    $('siteQuota').textContent = $('siteUsage').textContent = '取得できません';
  }
}
$('storageBtn').onclick = $('privacyHint').onclick = $('storageLink').onclick = showStorage;
$('guideBtn').onclick = $('helpBtn').onclick = () => $('guide').showModal();
$('error').querySelector('button').onclick = () => warn('');
let deletingId;
function confirmRemoval(record) {
  deletingId = record.id;
  $('resetInfo').textContent = '「' + displayTitle(record) + '」をこのブラウザから削除します。元には戻せません。';
  $('reset').showModal();
}
function renderRecords() {
  const list = $('records');
  list.replaceChildren();
  if (!summaries.length) list.textContent = '履歴はまだありません';
  for (const record of [...summaries].sort((a,b) => a.createdAt - b.createdAt)) {
    const entry = document.createElement('div');
    const text = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = displayTitle(record);
    const detail = document.createElement('small');
    detail.textContent = dateTime.format(record.createdAt) + ' · ' + formatBytes(record.bytes);
    text.append(title, detail);
    const del = document.createElement('button');
    del.className = 'icon';
    del.append(createElement(Trash2));
    del.setAttribute('aria-label', title.textContent + 'を削除');
    del.disabled = record.id === note.id && (dirty || phase !== 'idle');
    del.onclick = () => confirmRemoval(record);
    entry.append(text,del);
    list.append(entry);
  }
}
$('manage').onclick = $('manageLimit').onclick = $('organize').onclick = async () => {
  await asyncSave;
  try { await refreshHistory(); } catch {}
  renderRecords();
  $('library').showModal();
};
$('clear').onclick = () => confirmRemoval(note);
$('confirm').onclick = async () => {
  $('confirm').disabled = true;
  try {
    await asyncSave;
    const current = deletingId === note.id;
    if (current && phase !== 'idle') return;
    await deleteNote(deletingId);
    summaries = summaries.filter(item => item.id !== deletingId);
    if (current) openNote(fresh());
    else if (dirty) {
      persist();
      await asyncSave;
    }
    renderHistory();
    if ($('library').open) renderRecords();
    if ($('privacy').open) await showStorage();
  } catch { warn('削除できませんでした。ブラウザの設定をご確認ください。'); }
  finally {
    $('confirm').disabled = false;
    $('reset').close();
  }
};
function updateExportStatus() {
  const failed = !$('unsaved').hidden;
  const suggest = $('save').classList.contains('suggest');
  $('saveTitle').textContent = failed ? '文字起こしを端末に保存してください' :
    suggest ? '文字起こしを端末に保存しますか？' : '文字起こしを書き出す';
  $('saveReason').textContent = failed ? $('saveError').textContent :
    (dirty ? 'このブラウザに保存中です。' : 'このブラウザに保存済みです。') +
    '別のブラウザには引き継がれず、サイトデータを消すと履歴も消えます。';
  show('saveReason', suggest || failed);
  const size = new Blob([format(note.rows) + '\n']).size;
  $('saveInfo').textContent = (failed ? '未保存 ・ ' : '') +
    displayTitle(note) + ' ・ 本文 ' + (size/1000).toFixed(1) + ' KB';
  show('later', suggest);
}
function exportDialog(suggest = false) {
  $('save').classList.toggle('suggest', suggest);
  updateExportStatus();
  $('save').showModal();
}
$('later').onclick = () => $('save').close();
$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(format(note.rows));
    notify('テキストをコピーしました');
  } catch { notify('コピーできません。保存からテキストを書き出せます。'); }
};
$('backup').onclick = $('export').onclick = $('download').onclick = () => exportDialog();
document.querySelectorAll('[data-export]').forEach(button => {
  button.onclick = () => {
    download(note.rows, button.dataset.export, displayTitle(note));
    $('save').close();
  };
});
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.querySelectorAll('.close').forEach(button => { button.onclick = () => dialog.close(); });
  dialog.onclick = event => {
    if (event.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right ||
        event.clientY < r.top || event.clientY > r.bottom) dialog.close();
  };
});

window.addEventListener('beforeunload', event => {
  if (!dirty && !['recording','stopping','paused'].includes(phase)) return;
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('pagehide', () => {
  controller?.abort();
  dispose();
});
window.addEventListener('pageshow', event => {
  if (event.persisted && phase !== 'idle') location.reload();
});
async function initialize() {
  let selected, legacy, problem = false;
  try {
    legacy = await migrateSession();
    const id = legacy || sessionStorage.getItem(currentKey);
    if (id) selected = await getNote(id);
    summaries = await listNotes();
  } catch {
    problem = true;
  }
  if (legacy && selected) {
    try { localStorage.setItem(prefKey,JSON.stringify({lang:selected.lang, model:selected.model})); } catch {}
  }
  openNote(selected || fresh());
  if (problem) {
    updateBudget(null);
    warn('履歴にアクセスできません。停止後は必ず文字起こしを端末に保存してください。');
  }
  if (legacy) notify('以前の文字起こしを履歴に保存しました');
  installReady();
}
initialize();
