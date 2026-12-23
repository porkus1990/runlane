/** Steps 3 and 4: progress of the analyses, preview and taking over. */
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../../lib/api.ts';
import { LONG_TITLE, shortTitle } from './short-title.ts';
import { Glyph } from '../Glyph.tsx';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { Panel } from '../Panel.tsx';
import { isBusy, useAgentChoice, useImportAction } from './api.ts';
import { repoLabel, type GroupPreview, type Import, type ImportGroup } from './types.ts';

/** What the owner changed; everything else comes from the preview. */
interface Draft {
  include?: boolean;
  name?: string;
  slug?: string;
  columns?: Record<number, string>;
  off?: string[];
  kinds?: Record<string, string>;
  titles?: Record<string, string>;
  rules?: string;
  test?: string;
  setup?: string;
  useTest?: boolean;
  useSetup?: boolean;
}

export function Progress({ current }: { current: Import }) {
  const { t } = useTranslation('import');
  const cost = current.tasks.reduce((sum, task) => sum + task.cost_usd, 0);
  return (
    <Panel className="flex flex-col gap-2">
      <h2 className="project-tool-title">
        <Glyph name="Activity" size={20} />
        {t('progress.title')}
      </h2>
      <ul className="import-progress">
        {current.tasks.map((task) => {
          const repo = current.repos.find((r) => r.key === task.repo_key);
          return (
            <li key={task.id} className="flex flex-wrap gap-x-3 py-1">
              <span className="break-all">{repo ? repoLabel(repo) : t('progress.grouping')}</span>
              <span className={task.status === 'failed' ? 'text-danger' : 'text-muted'}>
                {t(`progress.status.${task.status}`)}
              </span>
              {task.error && <span className="w-full text-sm text-danger">{task.error}</span>}
            </li>
          );
        })}
      </ul>
      {current.waiting_for_runner && <p role="status">{t('progress.noRunner')}</p>}
      {cost > 0 && (
        <p className="text-sm text-muted">{t('progress.cost', { cost: cost.toFixed(2) })}</p>
      )}
    </Panel>
  );
}

function Command({
  label,
  value,
  use,
  onValue,
  onUse,
}: {
  label: string;
  value: string;
  use: boolean;
  onValue: (value: string) => void;
  onUse: (use: boolean) => void;
}) {
  const { t } = useTranslation('import');
  return (
    <div className="flex flex-col gap-1">
      <Field label={label} value={value} onChange={(e) => onValue(e.target.value)} />
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={use} onChange={(e) => onUse(e.target.checked)} />
        {t('preview.useCommand', { label })}
      </label>
    </div>
  );
}

function Group({
  group,
  preview,
  draft,
  change,
}: {
  group: ImportGroup;
  preview: GroupPreview;
  draft: Draft;
  change: (patch: Draft) => void;
}) {
  const { t } = useTranslation('import');
  const off = new Set(draft.off);
  const name = draft.name ?? group.name;

  return (
    <section
      aria-label={group.name}
      className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-4"
    >
      <label className="flex min-h-11 items-center gap-2 font-semibold">
        <input
          type="checkbox"
          checked={draft.include ?? true}
          onChange={(e) => change({ include: e.target.checked })}
        />
        {t('preview.include', { name: group.name })}
      </label>
      {preview.summary && <p className="whitespace-pre-line">{preview.summary}</p>}
      {preview.stack.length > 0 && (
        <p className="text-sm text-muted">{preview.stack.join(' · ')}</p>
      )}
      {preview.warnings.map((warning) => (
        <p key={warning} className="text-sm text-warning">
          {warning}
        </p>
      ))}

      {group.project_id ? (
        <p className="text-sm text-muted">{t('preview.existing')}</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field
              label={t('preview.name')}
              value={name}
              onChange={(e) => change({ name: e.target.value })}
              maxLength={100}
            />
            <Field
              label={t('preview.slug')}
              value={draft.slug ?? group.slug}
              onChange={(e) => change({ slug: e.target.value.toLowerCase() })}
              maxLength={40}
            />
          </div>
          <fieldset className="grid gap-2 sm:grid-cols-3">
            <legend className="mb-1 text-sm font-medium">{t('preview.columns')}</legend>
            {preview.columns.map((column, i) => (
              <input
                key={i}
                aria-label={t('preview.column', { number: i + 1 })}
                className="min-h-11 min-w-0 rounded-control border border-border bg-bg px-3"
                value={draft.columns?.[i] ?? column.name}
                maxLength={80}
                onChange={(e) => change({ columns: { ...draft.columns, [i]: e.target.value } })}
              />
            ))}
          </fieldset>
        </>
      )}

      <fieldset className="flex flex-col">
        <legend className="text-sm font-medium">
          {t('preview.cards', { count: preview.cards.length })}
        </legend>
        <p className="text-sm text-muted">{t('preview.kindNote')}</p>
        {preview.known_cards > 0 && (
          <p className="text-sm text-muted">{t('preview.known', { count: preview.known_cards })}</p>
        )}
        {preview.cards.map((card) => (
          <div key={card.key} className="flex flex-wrap items-start gap-x-3 py-1">
            {card.title.length > LONG_TITLE && (
              <label className="order-last flex w-full flex-col gap-1 pl-6 text-xs text-muted">
                {t('preview.shortTitle')}
                <input
                  className="min-h-11 rounded-control border border-border bg-bg px-3 text-sm text-text"
                  maxLength={300}
                  value={draft.titles?.[card.key] ?? shortTitle(card.title)}
                  onChange={(e) =>
                    change({ titles: { ...draft.titles, [card.key]: e.target.value } })
                  }
                />
              </label>
            )}
            <label className="flex min-h-11 min-w-0 flex-1 basis-56 items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={!off.has(card.key)}
                onChange={(e) =>
                  change({
                    off: e.target.checked
                      ? [...off].filter((k) => k !== card.key)
                      : [...off, card.key],
                  })
                }
              />
              <span className="min-w-0">
                <span className="line-clamp-3 break-words" title={card.title}>
                  {card.title}
                </span>
                <span className="block text-xs break-all text-muted">
                  {t(`board:priority.${card.priority}`, { defaultValue: card.priority })} ·{' '}
                  {card.source}
                </span>
              </span>
            </label>
            <select
              aria-label={t('preview.kind', { title: card.title })}
              className="min-h-11 rounded-control border border-border bg-bg px-3 text-sm"
              value={draft.kinds?.[card.key] ?? card.kind}
              onChange={(e) => change({ kinds: { ...draft.kinds, [card.key]: e.target.value } })}
            >
              {(['code', 'research', 'action'] as const).map((kind) => (
                <option key={kind} value={kind}>
                  {t(`board:kind.${kind}`)}
                </option>
              ))}
            </select>
          </div>
        ))}
      </fieldset>

      {!group.project_id && (
        <>
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            {t('preview.rules')}
            <textarea
              className="w-full rounded-control border border-border bg-bg p-3 font-normal"
              rows={4}
              value={draft.rules ?? preview.rules}
              onChange={(e) => change({ rules: e.target.value })}
            />
          </label>
          <p className="text-sm text-muted">{t('preview.commandNote')}</p>
          <Command
            label={t('preview.testCommand')}
            value={draft.test ?? preview.test_command ?? ''}
            use={draft.useTest ?? false}
            onValue={(test) => change({ test })}
            onUse={(useTest) => change({ useTest })}
          />
          <Command
            label={t('preview.setupCommand')}
            value={draft.setup ?? preview.setup_command ?? ''}
            use={draft.useSetup ?? false}
            onValue={(setup) => change({ setup })}
            onUse={(useSetup) => change({ useSetup })}
          />
        </>
      )}
    </section>
  );
}

export function PreviewStep({ current, onBack }: { current: Import; onBack: () => void }) {
  const { t } = useTranslation('import');
  const action = useImportAction(current.id);
  const agent = useAgentChoice();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [linkIssues, setLinkIssues] = useState(true);
  const open = current.groups.filter((g) => !current.applied[g.id]);
  const chosen = open.filter((g) => drafts[g.id]?.include ?? true);
  const failed = current.tasks.some((task) => task.status === 'failed');

  const apply = () =>
    action.mutate({
      path: '/apply',
      body: {
        link_issues: linkIssues,
        groups: chosen.map((group) => {
          const draft = drafts[group.id] ?? {};
          const preview = current.previews.find((p) => p.group_id === group.id)!;
          const off = new Set(draft.off);
          return {
            id: group.id,
            name: draft.name ?? group.name,
            slug: draft.slug ?? group.slug,
            columns: preview.columns.map((c, i) => draft.columns?.[i] || c.name),
            cards: preview.cards.filter((c) => !off.has(c.key)).map((c) => c.key),
            kinds: draft.kinds ?? {},
            // Long titles are sent as suggested or edited; the server keeps the original.
            titles: Object.fromEntries(
              preview.cards.flatMap((card) => {
                const title = (draft.titles?.[card.key] ?? shortTitle(card.title)).trim();
                return title && title !== card.title ? [[card.key, title]] : [];
              }),
            ),
            rules: draft.rules ?? preview.rules,
            test_command: (draft.useTest && (draft.test ?? preview.test_command)) || null,
            setup_command: (draft.useSetup && (draft.setup ?? preview.setup_command)) || null,
          };
        }),
      },
    });

  return (
    <div className="flex flex-col gap-4">
      {Object.entries(current.applied).length > 0 && (
        <Panel className="flex flex-col gap-1">
          <h2 className="project-tool-title">
            <Glyph name="CircleCheck" size={20} />
            {t('done.title')}
          </h2>
          {Object.entries(current.applied).map(([id, slug]) => (
            <Link key={id} to={`/projects/${slug}`} className="min-h-11 text-accent underline">
              {t('done.open', { name: current.groups.find((g) => g.id === id)?.name })}
            </Link>
          ))}
        </Panel>
      )}
      {open.map((group) => (
        <Group
          key={group.id}
          group={group}
          preview={current.previews.find((p) => p.group_id === group.id)!}
          draft={drafts[group.id] ?? {}}
          change={(patch) =>
            setDrafts((all) => ({ ...all, [group.id]: { ...all[group.id], ...patch } }))
          }
        />
      ))}
      {action.error && (
        <p role="alert" className="text-danger">
          {errorText(t, action.error)}
        </p>
      )}
      {open.length > 0 && (
        <>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={linkIssues}
              onChange={(e) => setLinkIssues(e.target.checked)}
            />
            {t('preview.linkIssues')}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button disabled={chosen.length === 0 || action.isPending} onClick={apply}>
              <Glyph name="Check" size={16} /> {t('preview.apply')}
            </Button>
            {failed && (
              <Button
                variant="secondary"
                disabled={isBusy(current) || action.isPending}
                onClick={() =>
                  action.mutate({
                    path: '/analyze',
                    body: { executor: agent.executor, hint: agent.hint },
                  })
                }
              >
                {t('preview.retry')}
              </Button>
            )}
            {Object.keys(current.applied).length === 0 && (
              <Button variant="ghost" onClick={onBack}>
                {t('preview.back')}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}
