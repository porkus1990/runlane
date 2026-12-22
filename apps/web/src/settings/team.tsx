import { useConfirm } from '../components/Confirmation.tsx';
import { useState } from 'react';
import { Glyph } from '../components/Glyph.tsx';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { projectsQuery } from '../board/api.ts';
import { Button } from '../components/Button.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';

const roles = ['viewer', 'developer', 'reviewer', 'lead'] as const;
interface Member {
  id: string;
  name: string;
  email: string;
  disabled: boolean;
  projects: { project_id: string; role: (typeof roles)[number] }[];
}
interface TeamData {
  members: Member[];
  teamProfile?: boolean;
  oidc: boolean;
  required: boolean;
}
function Team() {
  const { t } = useTranslation('settings');
  const ask = useConfirm();
  const [adding, setAdding] = useState(false);
  const team = useQuery({ queryKey: ['team'], queryFn: () => api<TeamData>('/team') });
  const projects = useQuery(projectsQuery);
  const change = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body: unknown }) =>
      api('/team' + path, { method, body }),
    onSuccess: async () => {
      await team.refetch();
    },
    gcTime: 0,
  });
  const failure = team.error ?? projects.error ?? change.error;
  return (
    <>
      {team.data && (
        <Button
          className="settings-add"
          variant={adding ? 'secondary' : 'primary'}
          aria-expanded={adding}
          disabled={change.isPending}
          onClick={() => {
            change.reset();
            setAdding(!adding);
          }}
        >
          <Glyph name={adding ? 'X' : 'Plus'} size={16} />
          {t(adding ? 'team.cancel' : 'team.add')}
        </Button>
      )}
      <p className="text-sm text-muted">{t('team.intro')}</p>
      {team.data?.teamProfile && <p className="text-sm">{t('team.profile')}</p>}
      {team.data &&
        projects.data
          ?.filter(
            (p) =>
              !p.archived &&
              p.defaults.independent_approval &&
              !team.data.members.some(
                (m) =>
                  !m.disabled &&
                  m.projects.some(
                    (r) => r.project_id === p.id && (r.role === 'reviewer' || r.role === 'lead'),
                  ),
              ),
          )
          .map((p) => (
            <p key={p.id} role="alert" className="text-sm text-warning">
              {t('team.missingReviewer', { name: p.name })}
            </p>
          ))}
      {team.data && adding && (
        <form
          className="settings-invite"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            change.mutate(
              { path: '', method: 'POST', body: Object.fromEntries(new FormData(form)) },
              { onSuccess: () => setAdding(false) },
            );
          }}
        >
          <Field label={t('team.name')} name="name" maxLength={100} required />
          <Field label={t('team.email')} name="email" type="email" autoComplete="off" required />
          {team.data.oidc ? (
            <Field label={t('team.subject')} name="subject" required />
          ) : (
            <Field
              type="password"
              autoComplete="new-password"
              label={t('team.password')}
              name="password"
              minLength={10}
              maxLength={200}
              required
            />
          )}
          <Button type="submit" className="self-end" disabled={change.isPending}>
            {t('team.create')}
          </Button>
        </form>
      )}
      {failure ? (
        <p className="text-danger" role="alert">
          {errorText(t, failure)}
        </p>
      ) : (
        change.isSuccess && (
          <p role="status" className="text-success">
            {t('team.saved')}
          </p>
        )
      )}
      {team.data?.members.map((member) => (
        <div key={member.id} className="grid gap-3 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 break-words">
              <p className="font-medium">{member.name}</p>
              <p className="text-sm text-muted">{member.email}</p>
            </div>
            <Button
              variant="secondary"
              disabled={change.isPending}
              onClick={async () => {
                if (member.disabled || (await ask(t('team.confirm', { name: member.name }))))
                  change.mutate({
                    path: '/' + member.id,
                    method: 'PATCH',
                    body: { disabled: !member.disabled },
                  });
              }}
            >
              {t(member.disabled ? 'team.enable' : 'team.disable')}
            </Button>
          </div>
          {projects.data?.length === 0 && <p className="text-sm text-muted">{t('team.empty')}</p>}
          {projects.data?.map((p) => (
            <label key={p.id} className="grid items-center gap-2 text-sm sm:grid-cols-2">
              <span className="break-words">{p.name}</span>
              <select
                aria-label={member.name + ' · ' + p.name}
                className="min-h-11 rounded-control border border-border bg-bg px-3"
                disabled={change.isPending}
                value={member.projects.find((m) => m.project_id === p.id)?.role ?? ''}
                onChange={(event) =>
                  change.mutate({
                    path: '/' + member.id + '/projects/' + p.id,
                    method: 'PUT',
                    body: { role: event.target.value || null },
                  })
                }
              >
                <option value="">{t('team.none')}</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {t('team.' + r)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
      ))}
    </>
  );
}
export default defineSection({
  titleKey: 'settings:team.title',
  order: 11,
  ownerOnly: true,
  component: Team,
});
