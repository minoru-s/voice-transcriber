// The browser decides if this device/profile is eligible. Never open a
// native prompt without the user pressing our install button.
export function setupInstall(notify) {
  const modal = document.getElementById('install');
  const manual = document.getElementById('installManual');
  const appGuide = document.getElementById('appGuide');
  const key = 'kotonote.install.after';
  const standalone = matchMedia('(display-mode: standalone), (display-mode: minimal-ui), (display-mode: window-controls-overlay)');
  const installed = () => standalone.matches || navigator.standalone === true;
  let pending, shown = false, ready = false, accepted = false;

  function snooze() {
    const date = new Date();
    const day = date.getDate();
    date.setMonth(date.getMonth() + 6, 1);
    const end = new Date(date.getFullYear(), date.getMonth() + 1, 0);
    date.setDate(Math.min(day, end.getDate()));
    try { localStorage.setItem(key, String(date.getTime())); } catch {}
  }
  function offer() {
    if (!ready || !pending || shown || installed() || accepted || document.hidden ||
        document.body.dataset.state !== 'idle' || document.querySelector('dialog[open]') ||
        !document.getElementById('unsaved').hidden || !document.getElementById('error').hidden ||
        document.activeElement?.matches('textarea, input')) return;
    try {
      if (Number(localStorage.getItem(key)) > Date.now()) return;
    } catch {}
    shown = true;
    modal.showModal();
  }
  function markInstalled() {
    accepted = true;
    pending = null;
    manual.hidden = appGuide.hidden = true;
    modal.close();
  }
  async function install() {
    if (!pending || installed()) return;
    const event = pending;
    pending = null;
    manual.hidden = true;
    modal.close();
    document.getElementById('guide').close();
    try {
      const result = await event.prompt();
      const choice = result ?? await event.userChoice;
      if (choice?.outcome === 'accepted') markInstalled();
      else snooze();
    } catch {
      notify('インストールを開始できませんでした。ブラウザのメニューをご確認ください。');
    }
  }
  appGuide.hidden = installed();
  manual.onclick = document.getElementById('installNow').onclick = install;
  // Includes the cancel button, Escape, and clicks on the backdrop.
  modal.addEventListener('close', () => {
    if (pending && !accepted) snooze();
  });
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    if (installed() || accepted) return;
    pending = event;
    manual.hidden = false;
    offer();
  });
  window.addEventListener('appinstalled', markInstalled);
  standalone.addEventListener('change', () => { if (installed()) markInstalled(); });
  document.addEventListener('visibilitychange', offer);
  document.addEventListener('close', offer, true);
  new MutationObserver(offer).observe(document.body, { attributes: true, attributeFilter: ['data-state'] });
  if (import.meta.env.PROD && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Browsers with storage disabled can still use the online app.
    });
  }
  return () => { ready = true; offer(); };
}
