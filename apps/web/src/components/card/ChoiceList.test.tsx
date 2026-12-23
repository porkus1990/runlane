import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ChoiceList } from './ChoiceList.tsx';

const render = (value: string[]) =>
  renderToStaticMarkup(
    <ChoiceList label="Tools" allowed={['a.read']} value={value} onChange={() => {}} />,
  );

describe('ChoiceList (project bounds)', () => {
  it('offers only the allowed choices', () => {
    const html = render([]);
    expect(html).toContain('a.read');
    expect(html).not.toContain('disabled=""');
  });
  it('keeps a stored value outside the list visible and checked, but not addable', () => {
    const html = render(['b.send']);
    expect(html).toContain('b.send');
    expect(html).toMatch(/checked=""/);
  });
});
