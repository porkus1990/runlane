/**
 * Generate the offline HTML state catalogue. Reference images alone are NOT a
 * successful app comparison. The strict comparison is in compare-workspace.mjs.
 */
/* global run, render, projects, tasks, products, document, steps, window */
import { chromium } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

const out = resolve(process.argv[2] ?? 'test-results/reference');
mkdirSync(out, { recursive: true });
const args = [
  '--disable-gpu-rasterization',
  '--disable-gpu',
  '--disable-partial-raster',
  '--run-all-compositor-stages-before-draw',
];
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args });
try {
  const clock = '2026-12-16T08:18:00.000Z';
  const settings = { locale: 'de-DE', timezoneId: 'Europe/Berlin', deviceScaleFactor: 1.5 };
  const page = await browser.newPage({ ...settings, serviceWorkers: 'block' });
  await page.clock.setFixedTime(new Date(clock));
  const url = 'http://reference.test/';
  await page.route('**/*', (r) =>
    r.request().url() === url
      ? r.fulfill({ contentType: 'text/html', path: resolve('docs/reference/Runlane.html') })
      : r.abort(),
  );
  await page.goto(url);
  const inventory = await page.evaluate(() => ({
    products: products.map((p) => p[0]),
    projects: projects.map((p) => p[0]),
    tasks: tasks().map((t) => t.key),
    steps: steps.map((s) => s[0]),
    categories:
      (render('apps'),
      Array.from(document.querySelectorAll('.filters [data-go]'), (e) => e.dataset.go)),
  }));
  const cases = [];
  const add = (name, view, ...actions) => cases.push({ name, view, actions });
  for (const view of new Set(['home', 'inbox', 'board', 'agents', 'apps', ...inventory.tasks]))
    add(view, view);
  for (const dialog of ['menu', 'settings', 'search', 'new', 'collapse'])
    add(dialog, 'home', dialog);
  add('search-filtered', 'home', 'search', 'query');
  add('draft-created', 'home', 'new', 'title', 'submit');
  add('paused', 'agents', 'pause');
  add('resumed', 'agents', 'pause', 'pause');
  const prepared = [];
  for (let i = 0; i < inventory.steps.length; i++) {
    add('edit-' + i, 'fix', 'step' + i);
    prepared.push('step' + i, 'submit');
    add('ready-' + (i + 1), 'fix', ...prepared);
  }
  add('started', 'fix', ...prepared, 'start');
  add('start-paused', 'fix', ...prepared, 'pause');
  for (const answer of ['yes', 'no']) {
    add(answer, 'question', answer);
    add(answer + '-sent', 'question', answer, 'reply');
  }
  add('answer-empty', 'question', 'reply');
  add('before', 'review', 'mode0');
  add('diff', 'review', 'mode2');
  for (const action of ['accept', 'revise']) {
    add(action, 'review', action);
    add(action + '-confirmed', 'review', action, 'submit');
  }
  inventory.projects.forEach((slug, i) => add('project-' + i, 'board', 'proj' + i));
  inventory.categories.slice(1).forEach((value, i) => add('filter-' + i, 'apps', value));
  inventory.products.forEach((id, i) => {
    add('service-' + id, 'apps', 'app' + i);
    add('toggle-' + id, 'apps', 'app' + i, 'submit');
  });
  const reference = [];
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  for (const [width, height] of [
    [1440, 940],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    for (const entry of cases) {
      if ((entry.name === 'menu' && width > 1000) || (entry.name === 'collapse' && width <= 1000))
        continue;
      await page.goto(url);
      await page.addStyleTag({ content: '* {transition:none!important}' });
      await page.evaluate(async ({ view, actions }) => {
        render('home');
        render(view);
        await document.fonts.ready;
        for (const action of actions) {
          if (action === 'submit') {
            const form = document.querySelector('dialog[open] form');
            if (!form?.checkValidity()) throw new Error('Invalid reference form');
            form.requestSubmit();
          } else if (action === 'query' || action === 'title') {
            const field = document.querySelector(action === 'query' ? '#q' : '#name');
            field.value = action === 'query' ? 'Rad' : 'Abfahrten speichern';
            field.dispatchEvent(new Event('input', { bubbles: true }));
          } else run(action);
        }
        await document.fonts.ready;
      }, entry);
      const { dialog, scrollY } = await page.evaluate(() => ({
        dialog: document.querySelector('dialog[open] h2')?.textContent ?? null,
        scrollY: window.scrollY,
      }));
      const file = entry.name + '-' + width + '.png';
      // Apply the same two-frame stability requirement as the app capture.
      const frame = () => page.screenshot({ caret: 'hide', animations: 'disabled' });
      let previous = await frame();
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await frame();
        if (previous.equals(current)) {
          writeFileSync(resolve(out, file), current);
          break;
        }
        assert.ok(attempt < 4, 'Unstable HTML reference: ' + file);
        previous = current;
      }
      reference.push({ ...entry, width, height, file, dialog, scrollY });
    }
  }
  assert.deepEqual(errors, []);
  assert.equal(new Set(reference.map((item) => item.file)).size, reference.length);
  writeFileSync(
    resolve(out, 'states.json'),
    JSON.stringify(
      { browser: browser.version(), args, clock, settings, inventory, reference },
      null,
      2,
    ),
  );
  console.log('HTML reference states:', cases.length, 'captures:', reference.length);
} finally {
  await browser.close();
}
