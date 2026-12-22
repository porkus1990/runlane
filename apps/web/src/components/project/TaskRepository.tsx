import { isPractice } from '../../lib/practice.ts';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Project, ProjectRepo, PublicConnection } from '@werkbank/shared';
import { api } from '../../lib/api.ts';
import { Dialog } from '../Dialog.tsx';
import { Recovery } from '../Recovery.tsx';
import { connectionsKey } from '../connections/ConnectionAccount.tsx';
import { importReposQuery } from '../import/api.ts';
import { repoLabel } from '../import/types.ts';
import { Repositories, useLinkRepository } from './ProjectSettings.tsx';

export function TaskRepository({
  project,
  repos,
  close,
}: {
  project: Project;
  repos: ProjectRepo[];
  close: () => void;
}) {
  const { t } = useTranslation('workspace');
  const [picked, setPicked] = useState('');
  const [manual, setManual] = useState(false);
  const accounts = useQuery({
    queryKey: connectionsKey,
    queryFn: () => api<{ connections: PublicConnection[] }>('/connections'),
    enabled: !repos.length,
  });
  const github = accounts.data?.connections.filter(
    (account) => account.type === 'github' && account.status === 'ok',
  );
  const connection = github?.length === 1 ? github[0] : undefined;
  const available = useQuery({
    ...importReposQuery(connection?.id ?? ''),
    enabled: !!connection && !manual && !repos.length,
    retry: false,
  });
  const add = useLinkRepository(project.id);
  const candidates =
    available.data?.repos
      .filter(({ repo, archived }) => repo.provider === 'github' && !archived)
      .map(({ repo }) => repo) ?? [];
  const selected = picked || (candidates.length === 1 ? candidates[0]!.key : '');
  const repo = candidates.find((candidate) => candidate.key === selected);
  const loading = accounts.isPending || (!!connection && available.isPending);
  if (manual || repos.length || (!loading && !candidates.length)) {
    return (
      <Dialog title={t('project:link')} onClose={close}>
        {available.error && <Recovery error={available.error} />}
        <Repositories project={project} repos={repos} onLinked={close} />
      </Dialog>
    );
  }
  return (
    <Dialog workspace title={t('linkRepo')} onClose={close}>
      {loading ? (
        <p>{t('common:loading')}</p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (repo && !add.isPending) {
              const { provider, owner, name, default_branch, connection_id } = repo;
              add.mutate(
                { provider, owner, name, default_branch, connection_id, local_path: null },
                { onSuccess: close },
              );
            }
          }}
        >
          <p>{t('chooseRepository')}</p>
          <label>
            GitHub
            <select
              required
              value={selected}
              onChange={(event) => {
                if (event.target.value === 'manual') setManual(true);
                else setPicked(event.target.value);
              }}
            >
              {candidates.length !== 1 && <option value="">–</option>}
              {candidates.map((candidate) => (
                <option key={candidate.key} value={candidate.key}>
                  {(candidates.length === 1 ? candidate.name : repoLabel(candidate)) +
                    ' · ' +
                    candidate.default_branch}
                </option>
              ))}
              <option value="manual">{t('manualRepository')}</option>
            </select>
          </label>
          <p>{t('oneRepository')}</p>
          {add.error && <Recovery error={add.error} />}
          <button type="submit" className="btn primary" disabled={!repo || add.isPending}>
            {t(isPractice ? 'demo:practice.simulate' : 'project:link')}
          </button>
        </form>
      )}
    </Dialog>
  );
}
