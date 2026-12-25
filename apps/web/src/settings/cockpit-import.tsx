/** Import of Personal Cockpit boards with a preview (AP 6.6). */
import { activeLanguage } from '../i18n/index.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { Button } from '../components/Button.tsx';
import { pluginsQuery, type PluginView } from '../components/plugins/types.ts';
import { api, errorText } from '../lib/api.ts';

interface PreviewCard {
  key: string;
  title: string;
  role: 'backlog' | 'todo' | 'waiting' | 'done';
  exists: boolean;
}

interface Preview {
  ignored: { name: string }[];
  boards: {
    slug: string;
    name: string;
    project: 'new' | 'existing' | 'archived';
    cards: PreviewCard[];
  }[];
}

interface File {
  name: string;
  content: string;
}

const importable = (board: Preview['boards'][number]) =>
  board.project === 'archived' ? [] : board.cards.filter((card) => !card.exists);

function Import() {
  const { t } = useTranslation('cockpit');
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<File[]>([]);
  const [excluded, setExcluded] = useState(new Set<string>());
  const preview = useMutation({
    mutationFn: (chosen: File[]) =>
      api<Preview>('/cockpit-import/preview', { method: 'POST', body: { files: chosen } }),
  });
  const apply = useMutation({
    mutationFn: (cards: string[]) =>
      api<{ projects: number; cards: number; skipped: number }>('/cockpit-import', {
        method: 'POST',
        body: { files, cards, locale: activeLanguage() },
      }),
    onSuccess: () => {
      preview.reset();
      return queryClient.invalidateQueries();
    },
  });

  const choose = async (list: FileList | null) => {
    const chosen = await Promise.all(
      [...(list ?? [])].map(async (file) => ({ name: file.name, content: await file.text() })),
    );
    setFiles(chosen);
    setExcluded(new Set());
    apply.reset();
    if (chosen.length > 0) preview.mutate(chosen);
  };

  const selected = (preview.data?.boards ?? [])
    .flatMap(importable)
    .filter((card) => !excluded.has(card.key))
    .map((card) => card.key);

  const toggle = (keys: string[], on: boolean) => {
    const next = new Set(excluded);
    for (const key of keys) {
      if (on) next.delete(key);
      else next.add(key);
    }
    setExcluded(next);
  };

  const error = preview.error ?? apply.error;

  return (
    <>
      <p className="text-sm text-muted">{t('intro')}</p>
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {t('files')}
        <input
          type="file"
          accept=".json,application/json"
          multiple
          className="min-h-11 max-w-full"
          onChange={(event) => void choose(event.target.files)}
        />
      </label>
      {preview.data && (
        <>
          {preview.data.boards.length === 0 && <p>{t('nothing')}</p>}
          {preview.data.ignored.length > 0 && (
            <p className="text-sm text-muted">
              {t('ignored', { names: preview.data.ignored.map((i) => i.name).join(', ') })}
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {preview.data.boards.map((board) => {
              const keys = importable(board).map((card) => card.key);
              return (
                <li key={board.slug} className="flex flex-col gap-1 border-t border-border pt-3">
                  <label className="flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={t('select', { name: board.name })}
                      checked={keys.some((key) => !excluded.has(key))}
                      disabled={keys.length === 0}
                      onChange={(event) => toggle(keys, event.target.checked)}
                    />
                    <strong>{board.name}</strong>
                  </label>
                  <p className="text-sm text-muted">
                    {t(board.project)} ·{' '}
                    {t('count', {
                      fresh: board.cards.filter((c) => !c.exists).length,
                      known: board.cards.filter((c) => c.exists).length,
                    })}
                  </p>
                  <details>
                    <summary className="min-h-11 cursor-pointer text-sm text-accent">
                      {t('show')}
                    </summary>
                    <ul className="flex flex-col">
                      {board.cards.map((card) => (
                        <li key={card.key}>
                          <label className="flex min-h-11 items-center gap-2 text-sm">
                            <input
                              type="checkbox"
                              checked={keys.includes(card.key) && !excluded.has(card.key)}
                              disabled={!keys.includes(card.key)}
                              onChange={(event) => toggle([card.key], event.target.checked)}
                            />
                            <span className="min-w-0 flex-1 break-words">{card.title}</span>
                            <span className="text-muted">
                              {card.exists ? t('exists') : t(`role.${card.role}`)}
                            </span>
                          </label>
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              );
            })}
          </ul>
          <Button
            className="self-start"
            disabled={selected.length === 0 || apply.isPending}
            onClick={() => apply.mutate(selected)}
          >
            {t('apply', { count: selected.length })}
          </Button>
        </>
      )}
      {apply.data && <p role="status">{t('done', apply.data)}</p>}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {errorText(t, error)}
        </p>
      )}
    </>
  );
}

function CockpitImport() {
  const { t } = useTranslation('cockpit');
  const plugins = useQuery({
    ...pluginsQuery,
    queryFn: () => api<{ plugins: PluginView[] }>('/plugins'),
  });
  if (!plugins.data) return null;
  const active = plugins.data.plugins.some(
    (p) => p.plugin_id === 'personal-cockpit' && p.enabled && !p.problem,
  );
  return active ? <Import /> : <p className="text-sm text-muted">{t('disabled')}</p>;
}

export default defineSection({
  titleKey: 'cockpit:title',
  order: 45,
  component: CockpitImport,
});
