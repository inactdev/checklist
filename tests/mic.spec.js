// The microphone test screen. The test browsers have no microphone, so a
// stand-in plays it: these check what the app does with the microphone, not
// whether an iPhone records.
import { test as base, expect } from '@playwright/test';
import { start } from './server.js';

// window.phone says how many times the microphone was asked for and whether it
// is on. Set `answer` to make the next request wait, or to refuse it.
function standIn() {
  const phone = (window.phone = { asked: 0, on: 0, answer: null });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      async getUserMedia() {
        phone.asked++;
        await phone.answer;
        phone.on++;
        return { getTracks: () => [{ stop: () => phone.on-- }] };
      },
    },
  });
  window.MediaRecorder = class {
    mimeType = 'audio/mp4';
    start() {}
    stop() {
      setTimeout(() => {
        this.ondataavailable({ data: new Blob(['x'.repeat(4000)]) });
        this.onstop();
      });
    }
  };
}

const test = base.extend({
  app: async ({ page }, use) => {
    await page.addInitScript(standIn);
    const app = await start();
    await page.goto(app.url);
    await page.getByRole('link', { name: 'Settings' }).click();
    await page.getByRole('link', { name: 'Microphone test' }).click();
    await use(app);
    await app.stop();
  },
});
// So that every request the page makes is one these tests can see.
test.use({ serviceWorkers: 'block' });

const record = (page) => page.getByRole('button', { name: 'Record' });
const stop = (page) => page.getByRole('button', { name: 'Stop' });
const message = (page) => page.locator('#mic-message');
const player = (page) => page.locator('#mic-player');
const on = (page) => page.evaluate(() => window.phone.on);

test('records and plays back time after time, sending and saving nothing', async ({ page, app }) => {
  await expect(page.getByRole('heading', { name: 'Microphone test' })).toBeVisible();
  await expect(page.locator('#add')).toBeHidden();
  await expect(page.locator('#talk')).toBeHidden();
  const saved = () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  const before = await saved();
  const sent = [];
  page.on('request', (request) => request.url().startsWith('blob:') || sent.push(request.url()));

  for (const n of [1, 2, 3]) {
    await record(page).click();
    await expect(stop(page)).toBeVisible();
    expect(await on(page)).toBe(1);
    await stop(page).click();
    await expect(message(page)).toContainText(`Recording ${n}: 0 seconds, 4 KB.`);
    await expect(player(page)).toBeVisible();
    await expect(player(page)).toHaveAttribute('src', /^blob:/);
    expect(await on(page)).toBe(0); // the microphone is off between recordings
  }
  expect(sent).toEqual([]);
  expect(await saved()).toBe(before);
});

test('leaving the screen turns the microphone off and drops the recording', async ({ page, app }) => {
  await record(page).click();
  await expect(stop(page)).toBeVisible();
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await expect.poll(() => on(page)).toBe(0);

  await page.goBack();
  await expect(record(page)).toBeEnabled();
  await expect(player(page)).toBeHidden();
  await expect(message(page)).toHaveText('');
});

test('leaving while the phone is still asking does not leave the microphone on', async ({ page, app }) => {
  await page.evaluate(() => {
    window.phone.answer = new Promise((resolve) => (window.allow = resolve));
  });
  await record(page).click();
  await expect(page.getByRole('button', { name: 'Waiting for the microphone…' })).toBeDisabled();
  await page.getByRole('link', { name: 'Lists' }).click();
  await expect(page.getByRole('heading', { name: 'Lists', exact: true })).toBeVisible();
  await page.evaluate(() => window.allow());
  await expect.poll(() => page.evaluate(() => [window.phone.asked, window.phone.on])).toEqual([1, 0]);
  await page.goBack();
  await expect(record(page)).toBeEnabled();
});

test('says why the microphone did not start, and lets you try again', async ({ page, app }) => {
  await page.evaluate(() => {
    window.phone.answer = Promise.reject(new DOMException('no', 'NotAllowedError'));
    window.phone.answer.catch(() => {});
  });
  await record(page).click();
  await expect(message(page)).toHaveText('The microphone did not start (NotAllowedError).');
  await page.evaluate(() => (window.phone.answer = null));
  await record(page).click();
  await expect(stop(page)).toBeVisible();
});
