/* global document, window, render, run, getComputedStyle */
// A second, separate diagnostic alongside the unmodified full-image comparison.
// Keep absolute dimensions in the report, including differences due to text wrapping
// and real input fields. Never change either page to make it match the other.
function measure() {
  const box = document.querySelector('dialog[open], #toast.show');
  if (!box) throw new Error('Expected an open dialog or a visible confirmation');
  const bounds = box.getBoundingClientRect();
  const toast = box.id === 'toast';
  const style = (node) => {
    const css = getComputedStyle(node);
    return Object.fromEntries(
      [
        'backgroundColor',
        'color',
        'borderRadius',
        'padding',
        'borderWidth',
        'fontFamily',
        'fontSize',
        'fontWeight',
        'lineHeight',
        'letterSpacing',
        'boxShadow',
      ].map((key) => [key, css[key]]),
    );
  };
  const shared = {
    ...style(box),
    centeredX: Math.abs(bounds.x + bounds.width / 2 - window.innerWidth / 2) < 0.02,
    noHorizontalOverflow: box.scrollWidth <= box.clientWidth,
    ...(toast
      ? { bottom: window.innerHeight - bounds.bottom }
      : {
          width: bounds.width,
          centeredY: Math.abs(bounds.y + bounds.height / 2 - window.innerHeight / 2) < 0.02,
          backdrop: getComputedStyle(box, '::backdrop').backgroundColor,
          blur: getComputedStyle(box, '::backdrop').backdropFilter,
        }),
  };
  const controls = Array.from(
    box.querySelectorAll('h2, h2 svg, .between .quiet, .btn, textarea, select'),
  ).map((node) => {
    const rect = node.getBoundingClientRect();
    return {
      tag: node.tagName,
      ...style(node),
      left: rect.left - bounds.left,
      width: rect.width,
      height: rect.height,
      ...(node.matches('.btn')
        ? { bottom: bounds.bottom - rect.bottom }
        : { top: rect.top - bounds.top }),
    };
  });
  return {
    shared,
    controls,
    width: bounds.width,
    height: bounds.height,
    inputs: box.querySelectorAll('input').length,
  };
}

export async function inspectLayout(ref, page, entry) {
  const { name, width, height } = entry;
  if (!/^(settings|edit-1|started|yes-sent|no-sent|accept|revise|service-.+)$/.test(name)) return;
  await ref.setViewportSize({ width, height });
  await ref.goto('http://reference.test/');
  await ref.addStyleTag({ content: '* {transition:none!important}' });
  await ref.evaluate(async ({ view, actions }) => {
    render('home');
    render(view);
    await document.fonts.ready;
    for (const action of actions) {
      if (action === 'submit') {
        const form = document.querySelector('dialog[open] form');
        if (!form.checkValidity()) throw new Error('Invalid template form');
        form.requestSubmit();
      } else run(action);
    }
    await document.fonts.ready;
  }, entry);
  const [expected, actual] = await Promise.all([ref.evaluate(measure), page.evaluate(measure)]);
  const changed = [];
  const compare = (key, a, b) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (typeof a === 'object' && typeof b === 'object' && a && b) {
      for (const sub of new Set([...Object.keys(a), ...Object.keys(b)]))
        compare(key + '.' + sub, a[sub], b[sub]);
    } else changed.push({ key, expected: a, actual: b });
  };
  compare('frame', expected.shared, actual.shared);
  compare('controls', expected.controls, actual.controls);
  return { expected, actual, changed };
}
