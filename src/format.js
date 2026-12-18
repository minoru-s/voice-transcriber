const pad = n => String(n).padStart(2, '0');

export function clock(seconds) {
  const n = Math.floor(seconds);
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60].map(pad).join(':');
}

function subtitleTime(seconds) {
  const ms = Math.round(seconds * 1000);
  return clock(ms / 1000) + ',' + String(ms % 1000).padStart(3, '0');
}

export function format(rows, mode = 'text') {
  return rows.filter(row => row.text.trim()).map(({start, end, text}, index) => {
    const body = text.trim();
    if (mode === 'srt') {
      return [index + 1, subtitleTime(start) + ' --> ' + subtitleTime(end), body.replace(/\n\s*\n/g, '\n')].join('\n');
    }
    if (mode === 'time') return '[' + clock(start) + '] ' + body;
    return body;
  }).join(mode === 'srt' ? '\n\n' : '\n');
}

export function download(rows, mode, title = '') {
  const now = new Date();
  const name = 'Kotonote-' + now.getFullYear() + pad(now.getMonth()+1) + pad(now.getDate()) +
    '-' + pad(now.getHours()) + pad(now.getMinutes()) + pad(now.getSeconds());
  const a = document.createElement('a');
  const file = new Blob([format(rows, mode) + '\n'], {type: 'text/plain;charset=utf-8'});
  a.href = URL.createObjectURL(file);
  const safeTitle = title.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').slice(0,60);
  a.download = (safeTitle || name) + (mode === 'time' ? '-時刻付き' : '') + (mode === 'srt' ? '.srt' : '.txt');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
