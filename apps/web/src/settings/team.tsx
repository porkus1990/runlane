import { useState } from 'react';
import { Glyph } from '../components/Glyph.tsx';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import { projectsQuery } from '../board/api.ts';
import { Button } from '../components/Button.tsx';
import { AccessBanner } from '../components/team/AccessBanner.tsx';
import { MemberRow, type Member } from '../components/team/MemberRow.tsx';
import { Field } from '../components/Field.tsx';
import { api, errorText } from '../lib/api.ts';

interface TeamData {
  members: Member[];
  teamProfile?: boolean;
  oidc: boolean;
  required: boolean;
  without_access?: string[];
}
function Team() {
  const { t } = useTranslation('settings');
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
      {team.data && (team.data.without_access?.length ?? 0) > 0 && (
        <AccessBanner
          count={team.data.without_access!.length}
          projects={projects.data}
          onDone={() => team.refetch()}
        />
      )}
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
              minLength={12}
              maxLength={256}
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
        <MemberRow key={member.id} member={member} projects={projects.data} oidc={team.data.oidc} />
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
