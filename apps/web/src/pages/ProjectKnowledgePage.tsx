import { useQuery } from '@tanstack/react-query';
import { useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KNOWLEDGE_TYPES,
  knowledgeContentSchema,
  type KnowledgeContent,
  type KnowledgeVersion,
} from '@werkbank/shared';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import { Panel } from '../components/Panel.tsx';
import { ProjectToolHeading } from '../planning/ProjectToolHeading.tsx';
import { formatDateTime } from '../i18n/format.ts';
import { api, errorText } from '../lib/api.ts';
import { type KnowledgeResponse, projectPath, usePlanningAction } from '../planning/api.ts';

const empty: KnowledgeContent = {
  title: '',
  text: '',
  type: 'architecture',
  source: { type: 'manual', reference: '' },
  mandatory: false,
  visibility: 'project',
  valid_from: null,
  valid_until: null,
};

export default function ProjectKnowledgePage() {
  const { t } = useTranslation('planning');
  const slug = useParams({ strict: false }).slug as string;
  const path = projectPath(slug);
  const [query, search] = useState('');
  const [editing, edit] = useState<KnowledgeVersion | 'new' | null>(null);
  const data = useQuery({
    queryKey: ['planning', slug, 'knowledge', query],
    queryFn: ({ signal }) =>
      api<KnowledgeResponse>(path + '/knowledge?q=' + encodeURIComponent(query), { signal }),
  });
  const action = usePlanningAction(slug, () => edit(null));
  const groups = new Map<string, KnowledgeVersion[]>();
  for (const entry of data.data?.entries ?? []) {
    const group = groups.get(entry.entry_id) ?? [];
    group.push(entry);
    groups.set(entry.entry_id, group);
  }
  const act = (body: object) => action.mutate({ path: path + '/knowledge', body });

  return (
    <div className="project-tool project-knowledge">
      <ProjectToolHeading path={path} page="knowledge">
        {data.data?.permissions.manage && !editing && (
          <Button onClick={() => edit('new')}>
            <Glyph name="Plus" size={16} />
            {t('createKnowledge')}
          </Button>
        )}
      </ProjectToolHeading>
      <label className="knowledge-search">
        <Glyph name="Search" size={17} />
        <input
          type="search"
          aria-label={t('search')}
          placeholder={t('search')}
          value={query}
          onChange={(event) => search(event.target.value)}
        />
      </label>
      {editing && (
        <KnowledgeEditor
          key={editing === 'new' ? 'new' : editing.id}
          initial={editing === 'new' ? empty : editing.content}
          saving={action.isPending}
          submit={(content) =>
            act(
              editing === 'new'
                ? { action: 'create', content }
                : {
                    action: 'replace',
                    entry_id: editing.entry_id,
                    base_version: editing.version,
                    content,
                  },
            )
          }
          cancel={() => edit(null)}
        />
      )}
      {data.isPending && <p role="status">{t('common:loading')}</p>}
      {(data.error || action.error) && (
        <p role="alert">
          {errorText(t, data.error ?? action.error)}{' '}
          <Button variant="secondary" onClick={() => void data.refetch()}>
            {t('retry')}
          </Button>
        </p>
      )}
      {action.isSuccess && <p role="status">{t('saved')}</p>}
      {data.data && groups.size === 0 && !editing && (
        <Panel>
          <p className="project-tool-empty">
            <Glyph name="BookOpen" size={23} />
            {t('emptyKnowledge')}
          </p>
        </Panel>
      )}
      {[...groups.values()].map(([entry, ...history]) => {
        if (!entry) return null;
        const conflict = data.data?.conflicts.some((group) => group.includes(entry.entry_id));
        const active = data.data?.active.find((ref) => ref.entry_id === entry.entry_id);
        const older = history[0];
        return (
          <Panel className="knowledge-entry" key={entry.entry_id}>
            <div className="project-tool-bar">
              <h2>{entry.content.title}</h2>
              <span className="project-tool-badge" data-status={entry.status}>
                {t('knowledgeStatus.' + entry.status)}
              </span>
            </div>
            <p className="project-tool-meta">
              {t('knowledgeType.' + entry.content.type)} ·{' '}
              {t('visibility.' + entry.content.visibility)} · v{entry.version}
            </p>
            <p className="project-tool-meta">
              {t('source')} · {t('sourceType.' + entry.content.source.type)} ·{' '}
              {entry.content.source.reference}
            </p>
            <p className="project-tool-meta">
              {entry.actor} · {formatDateTime(entry.created_at)}
            </p>
            {(entry.content.valid_from || entry.content.valid_until) && (
              <p>
                {t('validity')} ·{' '}
                {entry.content.valid_from
                  ? formatDateTime(entry.content.valid_from)
                  : t('unlimited')}{' '}
                –{' '}
                {entry.content.valid_until
                  ? formatDateTime(entry.content.valid_until)
                  : t('unlimited')}
              </p>
            )}
            {entry.content.mandatory && <p>{t('mandatory')}</p>}
            {conflict && <p role="status">{t('errors.knowledge_conflict')}</p>}
            {active && <p>{t('activeVersion', { version: active.version })}</p>}
            <p className="project-tool-copy whitespace-pre-wrap">{entry.content.text}</p>
            {history.length > 0 && (
              <details>
                <summary>{t('previousVersions')}</summary>
                {older && (
                  <section
                    className="knowledge-compare my-2 grid gap-2 sm:grid-cols-2"
                    aria-label={t('compare')}
                  >
                    <div>
                      <h3>v{older.version}</h3>
                      <p className="whitespace-pre-wrap">{older.content.text}</p>
                    </div>
                    <div>
                      <h3>v{entry.version}</h3>
                      <p className="whitespace-pre-wrap">{entry.content.text}</p>
                    </div>
                  </section>
                )}
                <ul>
                  {history.map((item) => (
                    <li key={item.id}>
                      <details>
                        <summary>
                          v{item.version} · {t('knowledgeStatus.' + item.status)} ·{' '}
                          {formatDateTime(item.created_at)}
                        </summary>
                        <p>
                          {item.actor} · {item.content.source.reference}
                        </p>
                        <p className="whitespace-pre-wrap">{item.content.text}</p>
                      </details>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {data.data?.permissions.manage && (
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => edit(entry)}>
                  <Glyph name="Pencil" size={16} /> {t('replace')}
                </Button>
                {entry.status === 'unverified' && (
                  <Button
                    disabled={action.isPending}
                    onClick={() =>
                      act({
                        action: 'confirm',
                        entry_id: entry.entry_id,
                        base_version: entry.version,
                      })
                    }
                  >
                    <Glyph name="Check" size={16} /> {t('confirmKnowledge')}
                  </Button>
                )}
                {entry.status !== 'archived' && (
                  <Button
                    variant="secondary"
                    disabled={action.isPending}
                    onClick={() =>
                      act({
                        action: 'archive',
                        entry_id: entry.entry_id,
                        base_version: entry.version,
                      })
                    }
                  >
                    <Glyph name="Folder" size={16} /> {t('archive')}
                  </Button>
                )}
              </div>
            )}
          </Panel>
        );
      })}
    </div>
  );
}

function KnowledgeEditor({
  initial,
  saving,
  submit,
  cancel,
}: {
  initial: KnowledgeContent;
  saving: boolean;
  submit: (content: KnowledgeContent) => void;
  cancel: () => void;
}) {
  const { t } = useTranslation('planning');
  const [value, set] = useState(initial);
  const [error, fail] = useState(false);
  return (
    <Panel>
      <h2 className="project-tool-title">
        <Glyph name="BookOpen" size={20} />
        {t(initial === empty ? 'createKnowledge' : 'replace')}
      </h2>
      <form
        className="project-tool-form sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = knowledgeContentSchema.safeParse(value);
          if (parsed.success) submit(parsed.data);
          else fail(true);
        }}
      >
        <label className="grid gap-1">
          {t('field.title')}
          <input
            required
            maxLength={200}
            autoFocus
            value={value.title}
            onChange={(event) => set({ ...value, title: event.target.value })}
          />
        </label>
        <label className="grid gap-1">
          {t('category')}
          <select
            value={value.type}
            onChange={(event) =>
              set({ ...value, type: event.target.value as KnowledgeContent['type'] })
            }
          >
            {KNOWLEDGE_TYPES.map((type) => (
              <option key={type} value={type}>
                {t('knowledgeType.' + type)}
              </option>
            ))}
          </select>
        </label>
        <label className="col-span-full grid gap-1">
          {t('field.description')}
          <textarea
            rows={5}
            required
            maxLength={24000}
            value={value.text}
            onChange={(event) => set({ ...value, text: event.target.value })}
          />
        </label>
        <label className="grid gap-1">
          {t('sourceTypeLabel')}
          <select
            value={value.source.type}
            onChange={(event) =>
              set({
                ...value,
                source: {
                  ...value.source,
                  type: event.target.value as KnowledgeContent['source']['type'],
                },
              })
            }
          >
            {(['manual', 'import', 'conversation'] as const).map((type) => (
              <option key={type} value={type}>
                {t('sourceType.' + type)}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          {t('source')}
          <input
            required
            maxLength={500}
            value={value.source.reference}
            onChange={(event) =>
              set({ ...value, source: { ...value.source, reference: event.target.value } })
            }
          />
        </label>
        <label className="grid gap-1">
          {t('visibilityLabel')}
          <select
            value={value.visibility}
            onChange={(event) =>
              set({
                ...value,
                mandatory: event.target.value === 'project' && value.mandatory,
                visibility: event.target.value as KnowledgeContent['visibility'],
              })
            }
          >
            <option value="project">{t('visibility.project')}</option>
            <option value="leads">{t('visibility.leads')}</option>
          </select>
        </label>
        {(['valid_from', 'valid_until'] as const).map((key) => (
          <label key={key} className="grid gap-1">
            {t('field.' + key)}
            <input
              type="date"
              value={value[key]?.slice(0, 10) ?? ''}
              onChange={(event) =>
                set({
                  ...value,
                  [key]: event.target.value ? event.target.value + 'T00:00:00.000Z' : null,
                })
              }
            />
          </label>
        ))}
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={value.mandatory}
            disabled={value.visibility !== 'project'}
            onChange={(event) => set({ ...value, mandatory: event.target.checked })}
          />
          {t('mandatory')}
        </label>
        {error && (
          <p className="col-span-full" role="alert">
            {t('formInvalid')}
          </p>
        )}
        <div className="col-span-full flex flex-wrap gap-2">
          <Button type="submit" disabled={saving}>
            {t('save')}
          </Button>
          <Button type="button" variant="secondary" onClick={cancel}>
            {t('cancel')}
          </Button>
        </div>
      </form>
    </Panel>
  );
}
