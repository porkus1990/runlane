import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { HelpText } from '../pages/Help.tsx';
import { MarkdownView } from './MarkdownEditor.tsx';

const views = {
  MarkdownView: (text: string) => renderToStaticMarkup(<MarkdownView text={text} />),
  HelpText: (text: string) => renderToStaticMarkup(<HelpText text={text} />),
};

describe.each(Object.entries(views))('%s links', (_name, render) => {
  it.each(['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'vbscript:x'])(
    'removes the dangerous target %s',
    (url) => {
      const html = render(`[klick](${url})`);
      expect(html).not.toMatch(/javascript:|data:|vbscript:/i);
      expect(html).not.toContain('href="alert');
    },
  );

  it('keeps https and mailto links, opened safely', () => {
    const html = render('[a](https://example.org) [b](mailto:x@example.org)');
    expect(html).toContain('href="https://example.org"');
    expect(html).toContain('href="mailto:x@example.org"');
    expect(html).toContain('rel="noreferrer"');
  });

  it('does not render raw HTML', () => {
    expect(render('<script>alert(1)</script><a href="javascript:1">x</a>')).not.toContain(
      '<script',
    );
  });
});

describe('MarkdownView', () => {
  it('keeps relative links', () => {
    expect(views.MarkdownView('[x](/board/a)')).toContain('href="/board/a"');
  });

  it('replaces images by links', () => {
    const html = views.MarkdownView('![logo](https://example.org/a.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('href="https://example.org/a.png"');
    expect(html).toContain('>logo</a>');
  });

  it('does not make a dangerous image source clickable', () => {
    const html = views.MarkdownView('![x](javascript:alert(1))');
    expect(html).not.toContain('<img');
    expect(html).not.toMatch(/javascript:/i);
  });
});
