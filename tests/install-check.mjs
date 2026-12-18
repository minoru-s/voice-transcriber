// Run against the local preview. All browser installation prompts are synthetic.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const url = 'http://127.0.0.1:4173/';
const storageKey = 'kotonote.install.after';
const browser = await chromium.launch();
const errors = [];

async function openPreview(standalone = false) {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 920 },
    timezoneId: 'Asia/Tokyo',
  });
  page.setDefaultTimeout(10000);
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.route('**/*', route => {
    const request = route.request();
    if (request.method() === 'GET' && request.url().startsWith(url)) return route.continue();
    errors.push(request.method() + ' ' + request.url());
    return route.abort();
  });
  await page.addInitScript(standalone => {
    window.installTestCalls = 0;
    // Prevent a real Chromium event from ever reaching the app, including on reload.
    window.addEventListener('beforeinstallprompt', event => {
      if (!event.isTrusted) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
    if (standalone) {
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = query => {
        const list = matchMedia(query);
        if (/display-mode\s*:\s*standalone/.test(query)) Object.defineProperty(list, 'matches', { value: true });
        if (/display-mode\s*:\s*browser/.test(query)) Object.defineProperty(list, 'matches', { value: false });
        return list;
      };
    }
  }, standalone);
  // Use a mid-month date to avoid end-of-month rollover in the six-month check.
  await page.clock.install({ time: new Date('2027-04-15T00:00:00Z') });
  await page.goto(url);
  await page.locator('#helpBtn').waitFor();
  return page;
}

async function offer(page, outcome) {
  return page.evaluate(outcome => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    const choice = { outcome, platform: 'web' };
    let resolveChoice;
    event.userChoice = new Promise(resolve => { resolveChoice = resolve; });
    event.prompt = async () => {
      window.installTestCalls++;
      resolveChoice(choice);
      return choice;
    };
    window.dispatchEvent(event);
    return event.defaultPrevented;
  }, outcome);
}

async function expectHidden(page, promptCalls = 0) {
  await page.clock.fastForward(15000);
  assert.equal(await page.isVisible('#install'), false);
  assert.equal(await page.evaluate(() => window.installTestCalls), promptCalls);
}

try {
  const page = await openPreview();
  await expectHidden(page);
  assert.ok(await offer(page, 'dismissed'), 'The app should defer the native prompt');
  await page.locator('#install[open]').waitFor();
  await page.click('#installLater');
  await page.locator('#install').waitFor({ state: 'hidden' });
  // HTMLDialogElement dispatches its close event asynchronously.
  await page.waitForFunction(key => Number(localStorage.getItem(key)) > Date.now(), storageKey);
  const { saved, expected } = await page.evaluate(key => {
    const later = new Date();
    later.setMonth(later.getMonth() + 6);
    return { saved: Number(localStorage.getItem(key)), expected: later.getTime() };
  }, storageKey);
  assert.ok(Math.abs(saved - expected) < 60000, 'Dismissal should defer for six calendar months, got ' + saved + ' expected ' + expected);
  await expectHidden(page);
  await page.reload();
  await page.locator('#helpBtn').waitFor();
  await offer(page, 'dismissed');
  await expectHidden(page);
  assert.equal(await page.evaluate(key => Number(localStorage.getItem(key)), storageKey), saved);
  console.log('PASS: eligibility event required, six-month dismissal persists on reload');

  await page.click('#helpBtn');
  await page.locator('#guide[open]').waitFor();
  await page.click('#guide #installManual');
  // The manual action may go straight to the browser or show the app dialog first.
  await page.waitForFunction(() => window.installTestCalls || document.querySelector('#install[open]'));
  if (!await page.evaluate(() => window.installTestCalls)) await page.click('#installNow');
  await page.waitForFunction(() => window.installTestCalls === 1);
  await expectHidden(page, 1);
  console.log('PASS: manual action remains available during the dismissal period');

  await page.evaluate(key => localStorage.setItem(key, String(Date.now() - 60000)), storageKey);
  await page.reload();
  await page.locator('#helpBtn').waitFor();
  await offer(page, 'accepted');
  await page.locator('#install[open]').waitFor();
  await page.click('#installNow');
  await page.waitForFunction(() => window.installTestCalls === 1);
  await page.locator('#install').waitFor({ state: 'hidden' });
  await expectHidden(page, 1);
  console.log('PASS: expired deferral allows a new invitation and acceptance closes it');

  // A separate browser context rules out the prior acceptance as the reason it stays hidden.
  const installed = await openPreview(true);
  await offer(installed, 'accepted');
  await expectHidden(installed);
  assert.deepEqual(errors, []);
  console.log('PASS: standalone mode suppresses the invitation');
} finally {
  await browser.close();
}
