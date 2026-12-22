import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Panel } from '../components/Panel.tsx';
import { initialDemo, transition, type DemoEvent, type DemoState } from './scenario.ts';

export function Scene() {
  const { t } = useTranslation('demo');
  const [state, setState] = useState<DemoState>(initialDemo);
  const actions = useRef<HTMLDivElement>(null);
  const moveFocus = useRef(false);
  const send = (event: DemoEvent) => {
    moveFocus.current = true;
    setState((current) => transition(current, event));
  };
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    actions.current?.querySelector('button')?.focus();
  }, [state.status]);
  const action = state.status === 'ready' ? 'START' : state.status === 'running' ? 'ASK' : null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold uppercase tracking-wide text-accent">
            {t('simulation')}
          </p>
          <h1 className="text-2xl font-semibold">{t('title')}</h1>
        </div>
        <Link to="/" className="text-accent underline">
          {t('back')}
        </Link>
      </div>
      <a
        href="/practice/"
        className="self-start rounded-control bg-accent px-4 py-2 font-semibold text-white"
      >
        {t('practice.enter')}
      </a>
      <ol aria-label={t('steps')} className="flex flex-wrap gap-2 text-sm">
        {(['ready', 'running', 'waiting', 'resumed', 'review', 'done'] as const).map((step) => (
          <li
            key={step}
            className={`rounded-control border px-3 py-2 ${state.status === step ? 'border-accent font-semibold' : 'border-border text-muted'}`}
          >
            {t(`status.${step}`)}
          </li>
        ))}
      </ol>
      <Panel>
        <p className="text-sm text-muted">
          {state.project.name} · {state.card.ref}
        </p>
        <h2 className="mt-1 text-xl font-semibold">{t('cardTitle')}</h2>
        <p className="mt-2 text-muted" role="status">
          {t(`description.${state.status}`)}
        </p>
        {state.answer && (
          <p className="mt-3 rounded-control bg-surface-2 p-3">
            {t('answer', { unit: state.answer })}
          </p>
        )}
        {state.checks === 'passed' && (
          <pre className="mt-3 overflow-auto rounded-control bg-surface-2 p-3 text-sm">
            {t('diff', { unit: state.unit })}
          </pre>
        )}
        {state.pullRequest && (
          <p className="mt-3 text-success">{t('pullRequest', { number: state.pullRequest })}</p>
        )}
        <div ref={actions} className="mt-5 flex flex-wrap gap-2">
          {action && (
            <Button onClick={() => send({ type: action })}>{t(`action.${action}`)}</Button>
          )}
          {state.status === 'waiting' && (
            <>
              <Button onClick={() => send({ type: 'ANSWER', unit: 'm' })}>{t('unit.m')}</Button>
              <Button variant="secondary" onClick={() => send({ type: 'ANSWER', unit: 'ft' })}>
                {t('unit.ft')}
              </Button>
            </>
          )}
          {state.status === 'resumed' && (
            <Button onClick={() => send({ type: 'FINISH' })}>{t('action.FINISH')}</Button>
          )}
          {state.status === 'review' && (
            <Button onClick={() => send({ type: 'MERGE' })}>{t('action.MERGE')}</Button>
          )}
          {state.status !== 'ready' && (
            <Button variant="secondary" onClick={() => send({ type: 'RESET' })}>
              {t('reset')}
            </Button>
          )}
        </div>
      </Panel>
    </div>
  );
}
