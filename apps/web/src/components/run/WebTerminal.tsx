/**
 * Web terminal of a run (AP 5.2). The screen is display only; after taking over, input goes as one
 * text or one of a few keys, never as raw keyboard (see `terminal/control.ts` of runner-core).
 */
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TerminalControl, TerminalKey } from '@runlane/runner-core/terminal/control';
import { Button } from '../Button.tsx';
import { Glyph } from '../Glyph.tsx';
import { Panel } from '../Panel.tsx';
import { TextAction } from './TextAction.tsx';

const RECONNECT_MS = 2_000;
const KEYS: TerminalKey[] = ['up', 'down', 'enter', 'escape'];

type Update = { type: 'state'; open: boolean; held: boolean } | { type: 'output'; data: string };

export default function WebTerminal({ runId }: { runId: string }) {
  const { t } = useTranslation('terminal');
  const box = useRef<HTMLDivElement>(null);
  const socket = useRef<WebSocket | null>(null);
  const [state, setState] = useState({ connected: false, open: false, held: false });

  useEffect(() => {
    const terminal = new Terminal({
      disableStdin: true,
      fontSize: 12,
      theme: {
        background: getComputedStyle(document.documentElement).getPropertyValue('--terminal-bg'),
      },
      scrollback: 2_000,
      // Links written by the agent are not followed.
      linkHandler: { activate: () => {} },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(box.current!);

    let stopped = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const resize = () => {
      fit.fit();
      const { cols, rows } = terminal;
      if (socket.current?.readyState === WebSocket.OPEN && cols >= 20 && rows >= 5) {
        socket.current.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    };
    const connect = () => {
      const url = new URL(`/api/runs/${runId}/terminal`, location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(url);
      socket.current = ws;
      let open = false;
      ws.onopen = () => {
        // The server sends the history again.
        terminal.reset();
        setState((s) => ({ ...s, connected: true }));
      };
      ws.onmessage = (event) => {
        const update = JSON.parse(String(event.data)) as Update;
        if (update.type === 'output') return terminal.write(update.data);
        // A terminal that just appeared has not heard the size yet.
        if (update.open && !open) resize();
        open = update.open;
        setState({ connected: true, open: update.open, held: update.held });
      };
      ws.onclose = () => {
        setState((s) => ({ ...s, connected: false }));
        if (!stopped) retry = setTimeout(connect, RECONNECT_MS);
      };
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(resize, 200);
    });
    fit.fit();
    observer.observe(box.current!);
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      clearTimeout(timer);
      observer.disconnect();
      socket.current?.close();
      terminal.dispose();
    };
  }, [runId]);

  const send = (control: TerminalControl) => {
    if (socket.current?.readyState !== WebSocket.OPEN) return false;
    socket.current.send(JSON.stringify(control));
    return true;
  };
  const ready = state.connected && state.open;

  return (
    <Panel className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="ops-heading">
          <Glyph name="SquareTerminal" />
          {t('title')}
        </h2>
        <Button
          variant={state.held ? 'secondary' : 'primary'}
          disabled={!ready}
          onClick={() => send({ type: state.held ? 'release' : 'takeover' })}
        >
          {t(state.held ? 'release' : 'takeover')}
        </Button>
      </div>
      <p className="text-sm text-muted">
        {t(
          !state.connected ? 'connecting' : !state.open ? 'waiting' : state.held ? 'held' : 'view',
        )}
      </p>
      <div
        ref={box}
        role="region"
        aria-label={t('screen')}
        className="h-96 min-w-0 overflow-hidden rounded-control bg-terminal p-1"
      />
      {ready && state.held && (
        <>
          <div role="group" aria-label={t('keys.label')} className="flex flex-wrap gap-2">
            {KEYS.map((key) => (
              <Button key={key} variant="secondary" onClick={() => send({ type: 'key', key })}>
                {t(`keys.${key}`)}
              </Button>
            ))}
          </div>
          <TextAction
            label={t('input')}
            submit={t('send')}
            pending={false}
            onSubmit={(text, done) => {
              if (send({ type: 'text', text })) done();
            }}
          />
        </>
      )}
    </Panel>
  );
}
