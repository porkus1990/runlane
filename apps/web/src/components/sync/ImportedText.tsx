import { useTranslation } from 'react-i18next';
import { readableText } from '../../sync/readable.ts';
import { MarkdownView } from '../MarkdownEditor.tsx';
import { Section } from '../card/Section.tsx';

/** The text of a card from a source: what to do (or, without steps, what it is about); the full record is folded. */
export function ImportedText({ text }: { text: string }) {
  const { t } = useTranslation('sync');
  const short = readableText(text);
  if (!short) return <MarkdownView text={text} />;
  return (
    <div className="flex flex-col gap-3">
      {short.steps.length > 0 && (
        <div>
          <h3 className="font-semibold">{t('text.steps')}</h3>
          <ul className="list-disc pl-5">
            {short.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </div>
      )}
      {short.steps.length === 0 && short.lead && <MarkdownView text={short.lead} />}
      <Section title={t('text.full')}>
        <MarkdownView text={text} />
      </Section>
    </div>
  );
}
