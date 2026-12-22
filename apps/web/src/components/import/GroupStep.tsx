/** Step 2: which repositories form a project, then start the analyses. */
import { useTranslation } from 'react-i18next';
import { errorText } from '../../lib/api.ts';
import { Glyph } from '../Glyph.tsx';
import { Button } from '../Button.tsx';
import { Panel } from '../Panel.tsx';
import { Select } from '../Select.tsx';
import { isBusy, useAgentChoice, useImportAction } from './api.ts';
import { repoLabel, type Import } from './types.ts';

export function GroupStep({ current, onAnalyze }: { current: Import; onAnalyze: () => void }) {
  const { t } = useTranslation('import');
  const action = useImportAction(current.id);
  const agent = useAgentChoice();
  const busy = isBusy(current) || action.isPending;
  const body = { executor: agent.executor, hint: agent.hint };

  /** Sends the groups after moving one repository (`to` = group index, or a new group). */
  const move = (key: string, to: number) => {
    const repo = current.repos.find((r) => r.key === key)!;
    const groups = current.groups.map((g) => ({
      name: g.name,
      repo_keys: g.repo_keys.filter((k) => k !== key),
    }));
    if (to < 0) groups.push({ name: repo.name, repo_keys: [key] });
    else groups[to]!.repo_keys.push(key);
    action.mutate({
      method: 'PATCH',
      body: { groups: groups.filter((g) => g.repo_keys.length > 0) },
    });
  };

  return (
    <Panel className="flex flex-col gap-4">
      <h2 className="project-tool-title">
        <Glyph name="Layers" size={20} />
        {t('groups.title')}
      </h2>
      <p className="text-sm text-muted">{t('groups.text')}</p>
      {current.groups.map((group, index) => (
        <section
          key={group.id}
          aria-label={group.name}
          className="flex flex-col gap-2 rounded-control border border-border p-3"
        >
          <h3 className="font-medium">
            {group.name}
            {group.project_id && (
              <span className="ml-2 text-sm text-accent">{t('groups.existing')}</span>
            )}
          </h3>
          <ul className="flex flex-col gap-2">
            {group.repo_keys.map((key) => {
              const repo = current.repos.find((r) => r.key === key)!;
              return (
                <li key={key} className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 break-all">{repoLabel(repo)}</span>
                  <Select
                    label={t('groups.project', { name: repo.name })}
                    hideLabel
                    value={index}
                    disabled={busy}
                    onChange={(e) => move(key, Number(e.target.value))}
                  >
                    {current.groups.map((other, i) => (
                      <option key={other.id} value={i}>
                        {other.name}
                      </option>
                    ))}
                    <option value={-1}>{t('groups.own')}</option>
                  </Select>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {agent.executors.length > 1 && (
        <Select
          label={t('agent.executor')}
          value={agent.executor}
          onChange={(e) => agent.setExecutor(e.target.value)}
        >
          {agent.executors.map((executor) => (
            <option key={executor}>{executor}</option>
          ))}
        </Select>
      )}
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        {t('agent.hint')}
        <textarea
          className="w-full rounded-control border border-border bg-bg p-3 font-normal"
          rows={3}
          value={agent.hint}
          onChange={(e) => agent.setHint(e.target.value)}
        />
      </label>
      <p className="text-sm text-muted">{t('agent.note')}</p>
      {action.error && (
        <p role="alert" className="text-danger">
          {errorText(t, action.error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() => action.mutate({ path: '/analyze', body }, { onSuccess: onAnalyze })}
        >
          <Glyph name="Play" size={16} /> {t('groups.analyze')}
        </Button>
        {current.repos.length > 1 && (
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => action.mutate({ path: '/suggest-groups', body })}
          >
            <Glyph name="WandSparkles" size={16} /> {t('groups.suggest')}
          </Button>
        )}
      </div>
    </Panel>
  );
}
