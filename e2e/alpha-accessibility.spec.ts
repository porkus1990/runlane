import { expect, test } from '@playwright/test';
import { signedIn } from './support/owner.ts';
import { expectAlphaLayout, prepareAlphaPage } from './support/alpha-fixtures.ts';

test.use({ storageState: signedIn });

for (const language of ['de', 'en'] as const) {
  for (const theme of ['light', 'dark'] as const) {
    test(`${language} ${theme} core controls have accessible names`, async ({ page }) => {
      await prepareAlphaPage(page, language, theme, 390);
      for (const route of ['/', '/agents', '/system', '/demo']) {
        await page.goto(route);
        await expectAlphaLayout(page, language);
        const unnamed = await page
          .locator('button, a, input, select, textarea')
          .evaluateAll((nodes) =>
            nodes
              .filter((node) => {
                if (
                  node instanceof HTMLInputElement ||
                  node instanceof HTMLSelectElement ||
                  node instanceof HTMLTextAreaElement
                )
                  return (
                    !node.getAttribute('aria-label') &&
                    !node.id &&
                    !node.getAttribute('name') &&
                    !node.labels?.length
                  );
                return !(
                  node.textContent?.trim() ||
                  node.getAttribute('aria-label') ||
                  node.getAttribute('title')
                );
              })
              .map((node) => node.outerHTML.slice(0, 120)),
          );
        expect(unnamed, `${language} ${theme} ${route}`).toEqual([]);
        for (const image of await page.locator('img').all())
          await expect(image).toHaveAttribute('alt');
      }
    });
  }
}

for (const language of ['de', 'en'] as const) {
  test(`${language} demo works by keyboard with enlarged text and reduced motion`, async ({
    page,
  }) => {
    await prepareAlphaPage(page, language, 'light', 390);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/demo');
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    await expect(page.locator('html')).toHaveCSS('font-size', '32px');
    const text =
      language === 'de'
        ? {
            start: 'Beispiellauf starten',
            ask: 'Rückfrage anzeigen',
            question: 'Welche Einheit soll die Achse verwenden?',
            unit: 'Meter (m)',
            finish: 'Prüfung anzeigen',
            diff: 'Achse auf m umgestellt',
            merge: 'Simulierten Merge abschließen',
            reset: 'Zurücksetzen',
          }
        : {
            start: 'Start example run',
            ask: 'Show question',
            question: 'Which unit should the axis use?',
            unit: 'Metres (m)',
            finish: 'Show checks',
            diff: 'Changed the axis to m',
            merge: 'Complete simulated merge',
            reset: 'Reset',
          };
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const start = button(text.start);
    await start.focus();
    await expect(start).toHaveCSS('outline-style', 'solid');
    for (const name of [text.ask, text.unit, text.finish, text.merge, text.reset, text.start]) {
      await page.keyboard.press('Enter');
      await expect(button(name)).toBeFocused();
      if (name === text.unit)
        await expect(page.getByRole('status').filter({ hasText: text.question })).toHaveText(
          text.question,
        );
      if (name === text.merge) await expect(page.locator('pre')).toHaveText(text.diff);
      await expectAlphaLayout(page, language);
    }
    expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
      true,
    );
  });
}

test('reduced motion removes animations, transitions and smooth scrolling', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      'beforeend',
      '<div id="rm" style="transition:opacity 2s ease 1s;animation:spin 3s infinite;scroll-behavior:smooth"></div>',
    );
  });
  const style = await page.locator('#rm').evaluate((node) => {
    const computed = getComputedStyle(node);
    const seconds = (value: string) => value.split(',').map((part) => parseFloat(part));
    return {
      transition: seconds(computed.transitionDuration),
      transitionDelay: seconds(computed.transitionDelay),
      animation: seconds(computed.animationDuration),
      scroll: computed.scrollBehavior,
    };
  });
  for (const value of [...style.transition, ...style.transitionDelay, ...style.animation])
    expect(value).toBeLessThanOrEqual(0.01);
  expect(style.scroll).toBe('auto');

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const normal = await page
    .locator('#rm')
    .evaluate((node) => parseFloat(getComputedStyle(node).transitionDuration));
  expect(normal).toBe(2);
});
