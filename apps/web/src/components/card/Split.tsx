import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ApiCard, BoardData } from '../../board/types.ts';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Section } from './Section.tsx';
export function Split({ board, card }: { board: BoardData; card: ApiCard }) {
  const { t } = useTranslation('card');
  const client = useQueryClient();
  const target = board.columns.find(
    (c) => c.role === 'backlog' && c.trigger?.on_enter !== 'start_run',
  );
  const [text, setText] = useState<string | null>(null);
  const [chain, setChain] = useState(true);
  const [created, setCreated] = useState<ApiCard[]>([]);
  const titles = (text ?? '')
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const split = useMutation({
    mutationFn: async () => {
      if (!target) return;
      let last = created.at(-1);
      for (const [index, title] of titles.entries()) {
        const { card: child } = await api<{ card: ApiCard }>(
          '/projects/' + board.project.slug + '/cards',
          {
            method: 'POST',
            body: {
              column_id: target.id,
              title,
              body: card.ref + ' · ' + card.title + '\n\n' + title,
              kind: card.kind === 'research' || card.kind === 'action' ? card.kind : 'code',
              labels: [card.ref],
              depends_on: chain && last ? [last.id] : [],
            },
          },
        );
        last = child;
        setCreated((prev) => [...prev, child]);
        setText(titles.slice(index + 1).join('\n'));
      }
    },
    onSettled: () =>
      Promise.all(
        ['board', 'projects'].map((key) => client.invalidateQueries({ queryKey: [key] })),
      ),
  });
  if (!target || card.archived) return null;
  return (
    <Section title={t('split.title')}>
      <div className="flex flex-col gap-2 text-sm">
        {text === null ? (
          <Button
            variant="secondary"
            onClick={() => {
              const lines = (card.body + '\n' + card.acceptance)
                .split('\n')
                .map((s) => s.trim())
                .filter((s) => /^([-*+] |\d+[.)] )/.test(s) && !/^[-*+] \[x\]/i.test(s))
                .map((s) => s.replace(/^(?:[-*+]|\d+[.)])\s+(?:\[ \]\s*)?/, ''));
              setText(
                [...new Set(lines)].join('\n') ||
                  ['plan', 'build', 'check']
                    .map((k) => t('split.' + k) + ' · ' + card.title)
                    .join('\n'),
              );
            }}
          >
            {t('split.suggest')}
          </Button>
        ) : (
          <>
            <p>{t('split.hint', { name: target.name })}</p>
            <textarea
              disabled={split.isPending}
              className="min-h-32 rounded-control border border-border p-3"
              aria-label={t('split.title')}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <label>
              <input
                disabled={split.isPending}
                type="checkbox"
                checked={chain}
                onChange={(e) => setChain(e.target.checked)}
              />{' '}
              {t('split.chain')}
            </label>
            <Button
              disabled={
                !titles.length ||
                titles.length > 30 ||
                titles.some((s) => s.length > 300) ||
                split.isPending
              }
              onClick={() => split.mutate()}
            >
              {t('split.create', { count: titles.length })}
            </Button>
            {created.map((c) => (
              <span key={c.id}>
                {c.ref} · {c.title}
              </span>
            ))}
            {split.error && (
              <p role="alert" className="text-danger">
                {errorText(t, split.error)}
              </p>
            )}
          </>
        )}
      </div>
    </Section>
  );
}
