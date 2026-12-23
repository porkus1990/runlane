import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { useConfirm } from '../ConfirmDialog.tsx';
import { RemoveDialog } from './RemoveDialog.tsx';
import { ResetLink } from './ResetLink.tsx';
import { downloadJson, exportFileName, memberStatus } from './member.ts';

export const roles = ['viewer', 'developer', 'reviewer', 'lead'] as const;
type Role = (typeof roles)[number];
export interface Member {
  id: string;
  name: string;
  email: string;
  disabled: boolean;
  must_change_password?: boolean;
  projects: { project_id: string; role: Role }[];
}

/** One member: status, access actions and role selection. Errors and busy state stay on the row. */
export function MemberRow({
  member,
  projects,
  oidc,
}: {
  member: Member;
  projects: { id: string; name: string }[] | undefined;
  oidc: boolean;
}) {
  const { t } = useTranslation('settings');
  const client = useQueryClient();
  const { ask, dialog } = useConfirm();
  const errorId = useId();
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Role selections are drafts until confirmed: project id -> chosen role ('' = no access).
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const change = useMutation({
    mutationFn: ({ path, method, body }: { path: string; method: string; body: unknown }) =>
      api('/team/' + member.id + path, { method, body }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['team'] }),
    gcTime: 0,
  });
  const exporter = useMutation({
    mutationFn: () => api<unknown>(`/team/${member.id}/export`),
    onSuccess: (data) => {
      downloadJson(exportFileName(member.id), data);
      setNotice(t('team.exported'));
    },
    gcTime: 0,
  });
  const busy = change.isPending || exporter.isPending;
  const failure = change.error ?? exporter.error;
  const current = (projectId: string) =>
    member.projects.find((m) => m.project_id === projectId)?.role ?? '';
  const send = (
    request: { path: string; method: string; body: unknown },
    message: string | null,
  ) => {
    setNotice(null);
    change.mutate(request, { onSuccess: () => setNotice(message) });
  };

  return (
    <div
      role="group"
      aria-label={member.name}
      aria-describedby={failure ? errorId : undefined}
      className="grid gap-3 border-t border-border pt-3"
    >
      {dialog}
      {removing && (
        <RemoveDialog
          member={member}
          onCancel={() => setRemoving(false)}
          onDone={() => {
            setRemoving(false);
            void client.invalidateQueries({ queryKey: ['team'] });
          }}
        />
      )}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 break-words">
          <p className="font-medium">
            {member.name}{' '}
            {memberStatus(member).map((status) => (
              <span
                key={status}
                className="ml-1 inline-block rounded-control border border-border px-2 py-0.5 align-middle text-xs font-normal"
              >
                {t(`team.${status}Badge`)}
              </span>
            ))}
          </p>
          <p className="text-sm text-muted">{member.email}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            disabled={busy}
            onClick={async () => {
              const enabling = member.disabled;
              const confirmed = await ask({
                title: t(enabling ? 'team.enableTitle' : 'team.disableTitle'),
                message: t(enabling ? 'team.enableConfirm' : 'team.confirm', { name: member.name }),
                confirmLabel: t(enabling ? 'team.enable' : 'team.disable'),
                destructive: !enabling,
              });
              if (confirmed)
                send(
                  { path: '', method: 'PATCH', body: { disabled: !member.disabled } },
                  t('team.saved'),
                );
            }}
          >
            {t(member.disabled ? 'team.enable' : 'team.disable')}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            aria-label={t('team.exportFor', { name: member.name })}
            onClick={() => {
              setNotice(null);
              exporter.mutate();
            }}
          >
            {t('team.export')}
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            aria-label={t('team.removeFor', { name: member.name })}
            onClick={() => setRemoving(true)}
          >
            {t('team.remove')}
          </Button>
        </div>
      </div>
      {!oidc && <ResetLink memberId={member.id} name={member.name} />}
      {projects?.length === 0 && <p className="text-sm text-muted">{t('team.empty')}</p>}
      {projects?.map((p) => {
        const draft = drafts[p.id];
        const dirty = draft !== undefined && draft !== current(p.id);
        return (
          <div key={p.id} className="grid items-center gap-2 text-sm sm:grid-cols-2">
            <label className="contents">
              <span className="break-words">{p.name}</span>
              <select
                aria-label={member.name + ' · ' + p.name}
                className="min-h-11 rounded-control border border-border bg-bg px-3"
                disabled={busy}
                value={draft ?? current(p.id)}
                onChange={(event) => setDrafts({ ...drafts, [p.id]: event.target.value })}
              >
                <option value="">{t('team.none')}</option>
                {roles.map((r) => (
                  <option key={r} value={r}>
                    {t('team.' + r)}
                  </option>
                ))}
              </select>
            </label>
            {dirty && (
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <Button
                  disabled={busy}
                  aria-label={
                    t('team.roleDraft', { name: member.name, project: p.name }) +
                    ': ' +
                    t('team.roleChange')
                  }
                  onClick={async () => {
                    const confirmed = await ask({
                      title: t('team.roleTitle'),
                      message: t('team.roleConfirm', {
                        name: member.name,
                        project: p.name,
                        role: draft ? t('team.' + draft) : t('team.none'),
                      }),
                      confirmLabel: t('team.roleChange'),
                      destructive: false,
                    });
                    if (!confirmed) return;
                    const { [p.id]: _discarded, ...rest } = drafts;
                    setDrafts(rest);
                    send(
                      {
                        path: '/projects/' + p.id,
                        method: 'PUT',
                        body: { role: draft || null },
                      },
                      t('team.saved'),
                    );
                  }}
                >
                  {t('team.roleChange')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    const { [p.id]: _discarded, ...rest } = drafts;
                    setDrafts(rest);
                  }}
                >
                  {t('team.roleDiscard')}
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {failure ? (
        <p id={errorId} role="alert" className="text-danger">
          {t('team.rowError', { name: member.name, message: errorText(t, failure) })}
        </p>
      ) : (
        notice && (
          <p role="status" className="text-success">
            {notice}
          </p>
        )
      )}
    </div>
  );
}
