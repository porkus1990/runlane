import { Link } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { Glyph } from '../components/Glyph.tsx';
import '../components/onboarding/guide.css';
import { initialDemo, transition, type DemoEvent, type DemoState } from './scenario.ts';

const steps = ['ready', 'running', 'waiting', 'resumed', 'review', 'done'] as const;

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
    <div className="guide-page">
      <div className="guide-heading">
        <h1>{t('title')}</h1>
        <Link to="/" className="guide-back">
          <Glyph name="ArrowLeft" size={15} />
          {t('back')}
        </Link>
      </div>
      <ol aria-label={t('steps')} className="guide-steps">
        {steps.map((step, index) => (
          <li
            key={step}
            className="guide-step"
            aria-current={state.status === step ? 'step' : undefined}
          >
            <span>
              {index < steps.indexOf(state.status) ? <Glyph name="Check" size={14} /> : index + 1}
            </span>
            {t(`status.${step}`)}
          </li>
        ))}
      </ol>
      <section className="guide-panel ws-panel">
        <div className="guide-meta">
          <Glyph name="Bike" size={17} />
          {state.project.name} · {state.card.ref}
          <span className="ws-badge gold">{t('simulation')}</span>
        </div>
        <h2>{t('cardTitle')}</h2>
        <p className="text-muted" role="status">
          {t(`description.${state.status}`)}
        </p>
        {state.answer && (
          <p className="rounded-control bg-surface-2 p-3">{t('answer', { unit: state.answer })}</p>
        )}
        {state.checks === 'passed' && (
          <pre className="whitespace-pre-wrap rounded-control bg-surface-2 p-3 text-sm">
            {t('diff', { unit: state.unit })}
          </pre>
        )}
        {state.pullRequest && (
          <p className="guide-account">
            <Glyph name="GitPullRequest" size={16} />
            {t('pullRequest', { number: state.pullRequest })}
          </p>
        )}
        <div ref={actions} className="mt-2 flex flex-wrap gap-2">
          {action && (
            <Button
              className="inline-flex items-center gap-2"
              onClick={() => send({ type: action })}
            >
              <Glyph name={action === 'START' ? 'Play' : 'MessageCircleQuestion'} size={15} />
              {t(`action.${action}`)}
            </Button>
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
            <Button
              variant="secondary"
              className="inline-flex items-center gap-2"
              onClick={() => send({ type: 'RESET' })}
            >
              <Glyph name="RotateCcw" size={15} />
              {t('reset')}
            </Button>
          )}
        </div>
        <div className="guide-footer">
          <a href="/practice/" className="guide-link">
            <Glyph name="LayoutDashboard" size={16} />
            {t('practice.enter')}
            <Glyph name="ArrowUpRight" size={15} />
          </a>
        </div>
      </section>
    </div>
  );
}
