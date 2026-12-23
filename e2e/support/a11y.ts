import type { Page } from '@playwright/test';

/**
 * Accessibility checks that run inside the page. They cover the rule families that axe-core rates
 * serious/critical (names, labels, roles, focus, contrast). axe-core itself is MPL-2.0 and not on
 * the licence allow-list, see DECISIONS E-08.
 */
export type A11yViolation = { rule: string; target: string };

export async function scanA11y(
  page: Page,
  ignore: readonly string[] = [],
): Promise<A11yViolation[]> {
  const found = await page.evaluate(() => {
    const out: { rule: string; target: string }[] = [];
    const describe = (el: Element) => {
      const id = el.id ? `#${el.id}` : '';
      const cls = el.getAttribute('class')?.split(/\s+/)[0];
      const text = (el.textContent ?? '').trim().slice(0, 30);
      return `${el.tagName.toLowerCase()}${id}${cls ? `.${cls}` : ''}${text ? ` "${text}"` : ''}`;
    };
    const visible = (el: Element) => {
      const style = getComputedStyle(el);
      return (
        style.visibility !== 'hidden' && style.display !== 'none' && el.getClientRects().length > 0
      );
    };
    const byId = (id: string) => document.getElementById(id);
    const nameOf = (el: Element): string => {
      const labelledby = el.getAttribute('aria-labelledby');
      if (labelledby) {
        const text = labelledby
          .split(/\s+/)
          .map((id) => byId(id)?.textContent?.trim() ?? '')
          .join(' ')
          .trim();
        if (text) return text;
      }
      const label = el.getAttribute('aria-label')?.trim();
      if (label) return label;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLSelectElement ||
        el instanceof HTMLTextAreaElement
      ) {
        const labels = Array.from(el.labels ?? [])
          .map((l) => l.textContent?.trim() ?? '')
          .join(' ')
          .trim();
        if (labels) return labels;
        if (
          el instanceof HTMLInputElement &&
          ['button', 'submit', 'reset'].includes(el.type) &&
          el.value
        )
          return el.value;
      }
      const alt = Array.from(el.querySelectorAll('img[alt]'))
        .map((i) => i.getAttribute('alt')?.trim() ?? '')
        .join('');
      const clone = el.cloneNode(true) as Element;
      clone.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
      const text = (clone.textContent ?? '').trim() || alt;
      if (text) return text;
      return el.getAttribute('title')?.trim() ?? '';
    };

    if (!document.documentElement.getAttribute('lang'))
      out.push({ rule: 'html-has-lang', target: 'html' });
    if (!document.title.trim()) out.push({ rule: 'document-title', target: 'title' });

    for (const el of document.querySelectorAll('button, [role="button"], a[href], [role="link"]'))
      if (visible(el) && !nameOf(el))
        out.push({ rule: el.tagName === 'A' ? 'link-name' : 'button-name', target: describe(el) });

    for (const el of document.querySelectorAll('input, select, textarea')) {
      if (
        el instanceof HTMLInputElement &&
        ['hidden', 'button', 'submit', 'reset'].includes(el.type)
      )
        continue;
      if (visible(el) && !nameOf(el)) out.push({ rule: 'form-field-label', target: describe(el) });
    }
    for (const el of document.querySelectorAll('img'))
      if (!el.hasAttribute('alt')) out.push({ rule: 'image-alt', target: describe(el) });
    for (const el of document.querySelectorAll(
      'dialog[open], [role="dialog"], [role="alertdialog"]',
    ))
      if (visible(el) && !nameOf(el)) out.push({ rule: 'dialog-name', target: describe(el) });
    for (const el of document.querySelectorAll(
      '[role="toolbar"], [role="tablist"], [role="region"]',
    ))
      if (visible(el) && !el.getAttribute('aria-label') && !el.getAttribute('aria-labelledby'))
        out.push({ rule: 'role-needs-name', target: describe(el) });
    for (const el of document.querySelectorAll('[tabindex]'))
      if (Number(el.getAttribute('tabindex')) > 0)
        out.push({ rule: 'tabindex', target: describe(el) });
    for (const el of document.querySelectorAll('[aria-hidden="true"]'))
      if (
        el.matches('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])') ||
        el.querySelector('a[href], button:not([tabindex="-1"]), input, select, textarea')
      )
        out.push({ rule: 'aria-hidden-focus', target: describe(el) });
    for (const el of document.querySelectorAll(
      '[aria-labelledby], [aria-describedby], label[for]',
    )) {
      const refs = (
        el.getAttribute('aria-labelledby') ??
        el.getAttribute('aria-describedby') ??
        el.getAttribute('for') ??
        ''
      )
        .split(/\s+/)
        .filter(Boolean);
      for (const id of refs)
        if (!byId(id)) out.push({ rule: 'dangling-reference', target: `${describe(el)} -> ${id}` });
    }
    const ids = Array.from(document.querySelectorAll('[id]')).map((n) => n.id);
    for (const id of new Set(ids.filter((v, i) => ids.indexOf(v) !== i)))
      out.push({ rule: 'duplicate-id', target: id });

    // Contrast of rendered text (WCAG AA: 4.5:1, large text 3:1).
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    const rgba = (css: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r!, g!, b!, a! / 255];
    };
    const over = (top: number[], bottom: number[]): number[] => {
      const a = top[3]!;
      return [0, 1, 2].map((i) => top[i]! * a + bottom[i]! * (1 - a)).concat([1]);
    };
    const lum = (c: number[]) => {
      const [r, g, b] = c.slice(0, 3).map((v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    const backdrop = (el: Element): number[] | null => {
      const layers: number[][] = [];
      let opaque = false;
      for (let node: Element | null = el; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.backgroundImage !== 'none') return null; // gradients and images are checked by eye
        const bg = rgba(style.backgroundColor);
        if (bg[3]! > 0) layers.push(bg);
        if (bg[3] === 1) {
          opaque = true;
          break;
        }
      }
      let result = [255, 255, 255, 1];
      if (!opaque) {
        const page = rgba(getComputedStyle(document.body).backgroundColor);
        if (page[3] === 1) result = page;
      }
      for (const layer of layers.reverse()) result = over(layer, result);
      return result;
    };
    const seen = new Set<Element>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const el = node.parentElement;
      if (!el || seen.has(el) || !node.textContent?.trim()) continue;
      seen.add(el);
      if (['SCRIPT', 'STYLE'].includes(el.tagName) || !visible(el)) continue;
      if (el.closest('[disabled], [aria-disabled="true"]')) continue; // exempt by WCAG 1.4.3
      const style = getComputedStyle(el);
      const bg = backdrop(el);
      if (!bg) continue;
      let opacity = 1;
      for (let n: Element | null = el; n; n = n.parentElement)
        opacity *= Number(getComputedStyle(n).opacity);
      const raw = rgba(style.color);
      const fg = over([raw[0]!, raw[1]!, raw[2]!, raw[3]! * opacity], bg);
      const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5))
        out.push({ rule: 'color-contrast', target: `${describe(el)} ${ratio.toFixed(2)}:1` });
    }
    return out;
  });
  return found.filter((v) => !ignore.includes(v.rule));
}
