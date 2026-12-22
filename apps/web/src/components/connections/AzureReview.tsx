import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { PublicConnection } from '@werkbank/shared';
import { api, errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Field } from '../Field.tsx';
import { MessagePreview, type Draft } from '../FlowReviews.tsx';
import { Select } from '../Select.tsx';

type Evidence = {
  status: 'pending' | 'passed' | 'failed';
  branch: string;
  targetBranch: string;
  commit: string;
  policies: number[];
  pullRequestUrl: string;
  ready: boolean;
  token?: string;
};

const post = <T,>(path: string, body: unknown) =>
  api<T>('/flows/' + path, { method: 'POST', body });

export function AzureReview({
  connection,
  connections,
}: {
  connection: PublicConnection;
  connections: PublicConnection[];
}) {
  const { t } = useTranslation('flows');
  const query = useQueryClient();
  const [card, setCard] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [input, setInput] = useState({
    repositories: '',
    pipelines: '',
    pullRequest: '',
    build: '',
  });
  const targets = connections.filter(
    (other) =>
      other.type === 'azure_devops' &&
      ['tenant', 'scope', 'azureProject'].every(
        (key) =>
          String(other.config[key]).toLowerCase() === String(connection.config[key]).toLowerCase(),
      ),
  );
  const code = targets.filter((other) => other.config['access'] === 'repos');
  const repository = code.find((r) => r.id === input.repositories)?.config['repository'];
  const pipelines = targets.filter(
    (other) => other.config['access'] === 'pipelines' && other.config['repository'] === repository,
  );
  const comments = targets.filter((other) => other.config['access'] === 'comments');
  const review = useMutation({
    mutationFn: () => post<Evidence>('azure/check', { card, ...input }),
  });
  const saved = useMutation({
    mutationFn: () => post<{ evidence: Evidence | null }>('azure/saved', { card }),
  });
  const link = useMutation({
    mutationFn: () => post<Evidence>('azure/link', { card, ...input, token: review.data?.token }),
  });
  const message = { card, connection: connectionId, text: t('azure.resultText'), azure: input };
  const draft = useMutation({ mutationFn: () => post<Draft>('draft', message) });
  const send = useMutation({
    mutationFn: () => post<{ state: string }>('send', { ...message, hash: draft.data?.hash }),
    onSettled: async () => {
      draft.reset();
      await query.invalidateQueries({ queryKey: ['flow-pending'] });
    },
  });
  const busy =
    review.isPending || draft.isPending || send.isPending || link.isPending || saved.isPending;
  const error = review.error ?? draft.error ?? send.error ?? link.error ?? saved.error;
  const evidence = review.data;
  const accounts = (options: PublicConnection[]) =>
    options.map((choice) => (
      <option key={choice.id} value={choice.id}>
        {choice.name}
      </option>
    ));

  return (
    <details>
      <summary className="cursor-pointer py-2 font-medium">{t('azure.review')}</summary>
      {!code.length && <p className="text-sm">{t('azure.setupCode')}</p>}
      <form
        className="grid gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          draft.reset();
          send.reset();
          link.reset();
          saved.reset();
          review.mutate();
        }}
      >
        <fieldset
          disabled={busy}
          className="grid gap-3 sm:grid-cols-2"
          onChange={() => {
            review.reset();
            draft.reset();
            send.reset();
            link.reset();
            saved.reset();
          }}
        >
          <Field
            label={t('card')}
            required
            value={card}
            maxLength={128}
            onChange={(event) => setCard(event.target.value)}
          />
          <Select
            label={t('azure.repos')}
            required
            value={input.repositories}
            onChange={(event) =>
              setInput({ ...input, repositories: event.target.value, pipelines: '' })
            }
          >
            <option value="">{t('choose')}</option>
            {accounts(code)}
          </Select>
          <Select
            label={t('azure.pipelines')}
            required
            value={input.pipelines}
            onChange={(event) => setInput({ ...input, pipelines: event.target.value })}
          >
            <option value="">{t('choose')}</option>
            {accounts(pipelines)}
          </Select>
          {input.repositories && !pipelines.length && <p>{t('azure.setupBuild')}</p>}
          {(['pullRequest', 'build'] as const).map((field) => (
            <Field
              key={field}
              label={t('azure.' + field)}
              required
              inputMode="numeric"
              pattern="[1-9][0-9]{0,9}"
              maxLength={10}
              value={input[field]}
              onChange={(event) => setInput({ ...input, [field]: event.target.value })}
            />
          ))}
        </fieldset>
        <div>
          <Button type="submit" variant="secondary" disabled={busy || !code.length}>
            {t(review.isPending ? 'azure.checking' : 'azure.check')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy || !card.trim()}
            onClick={() => saved.mutate()}
          >
            {t('azure.showSaved')}
          </Button>
        </div>
      </form>
      {saved.data && (
        <p role="status" className="break-all">
          {saved.data.evidence
            ? t('azure.savedCommit', { commit: saved.data.evidence.commit })
            : t('azure.noSaved')}
        </p>
      )}
      {evidence && (
        <div className="grid gap-3 py-3 text-sm">
          <div role="status" className="break-all">
            <p>{t('azure.status.' + evidence.status)}</p>
            <p>{t('azure.branch', { branch: evidence.branch, target: evidence.targetBranch })}</p>
            <p>{t('azure.commit', { commit: evidence.commit })}</p>
            <p>
              {evidence.policies.length
                ? t('azure.policyBlocked', { policies: evidence.policies.join(', ') })
                : t('azure.policyPassed')}
            </p>
            <a
              className="underline"
              href={evidence.pullRequestUrl}
              target="_blank"
              rel="noreferrer"
            >
              {t('azure.openPR')}
            </a>
          </div>
          {evidence.ready && (
            <>
              <div>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => link.mutate()}
                >
                  {t('azure.link')}
                </Button>
              </div>
              {link.data && (
                <p role="status">{t('azure.savedCommit', { commit: link.data.commit })}</p>
              )}
              {comments.length > 0 ? (
                <>
                  <Select
                    label={t('azure.comments')}
                    value={connectionId}
                    disabled={busy}
                    onChange={(event) => {
                      setConnectionId(event.target.value);
                      draft.reset();
                      send.reset();
                    }}
                  >
                    <option value="">{t('choose')}</option>
                    {accounts(comments)}
                  </Select>
                  <div>
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={busy || !connectionId}
                      onClick={() => draft.mutate()}
                    >
                      {t('draft')}
                    </Button>
                  </div>
                </>
              ) : (
                <p>{t('azure.setupComment')}</p>
              )}
              {draft.data && (
                <>
                  <MessagePreview draft={draft.data} />
                  {draft.data.state === 'ready' ? (
                    <div>
                      <Button type="button" disabled={busy} onClick={() => send.mutate()}>
                        {t(draft.data.review ? 'request' : 'azure.send')}
                      </Button>
                    </div>
                  ) : (
                    <p role="status">
                      {t(draft.data.state === 'done' ? 'done' : 'errors.unknown')}
                    </p>
                  )}
                </>
              )}
              {send.data && <p role="status">{t(send.data.state)}</p>}
            </>
          )}
        </div>
      )}
      {error && <p role="alert">{errorText(t, error)}</p>}
    </details>
  );
}
