import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { Project, PublicConnection } from '@werkbank/shared';
import { Dialog } from '../components/Dialog.tsx';
import { api, ApiRequestError, errorText } from '../lib/api.ts';
import { isPractice } from '../lib/practice.ts';

type Service = 'mail' | 'calendar';
type Action = 'import' | 'draft' | 'send' | 'create' | 'move' | 'cancel';
type Input = { action: Action; connection: string } & Record<string, unknown>;
type Item = {
  id: string;
  subject: string | null;
  receivedDateTime?: string;
  type?: string;
  isOrganizer?: boolean;
  isAllDay?: boolean;
  isCancelled?: boolean;
  showAs?: string;
  start?: { dateTime: string };
  end?: { dateTime: string };
};
type Preview = {
  id: string;
  action: Action;
  title?: string;
  project?: string;
  excerpt?: string;
  recipient?: string;
  subject?: string;
  content?: string;
  start?: string;
  end?: string;
  attendees?: string[];
  conflicts?: { start: string; end: string; status: string }[];
};
type Read = {
  drafts?: { id: string; created: string }[];
  items: Item[];
  truncated: boolean;
  pending: boolean;
};
const post = <T,>(path: string, body: unknown) =>
  api<T>(`/flows/outlook/${path}`, { method: 'POST', body });
const defaultStart = () =>
  new Date(Math.ceil(Date.now() / 3600000) * 3600000).toISOString().slice(0, 16);
const utc = (value: string) => new Date(value + 'Z').toISOString();
const eventTime = (value?: string) => value?.replace('T', ' ').slice(0, 16) ?? '';

function OutlookService({
  connection,
  service,
}: {
  connection: PublicConnection;
  service: Service;
}) {
  const { t, i18n } = useTranslation();
  const en = i18n.resolvedLanguage?.startsWith('en');
  const l = (de: string, eng: string) => (en ? eng : de);
  const mail = service === 'mail';
  const [results, setResults] = useState<Read>();
  const [item, setItem] = useState('');
  const [project, setProject] = useState('');
  const [subject, setSubject] = useState('');
  const [content, setContent] = useState('');
  const [recipient, setRecipient] = useState('');
  const [draft, setDraft] = useState('');
  const [attendees, setAttendees] = useState('');
  const [start, setStart] = useState(defaultStart);
  const [end, setEnd] = useState(() =>
    new Date(Date.parse(defaultStart() + 'Z') + 3600000).toISOString().slice(0, 16),
  );
  const [preview, setPreview] = useState<{ value: Preview; input: Input }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [status, setStatus] = useState('');
  const projects = useQuery({
    queryKey: ['outlook-projects'],
    queryFn: () => api<{ projects: Project[] }>('/projects'),
    enabled: mail,
  });
  const read = connection.scopes.includes(mail ? 'Mail.Read' : 'Calendars.Read');
  const draftAccess = connection.scopes.includes('Mail.ReadWrite');
  const sendAccess = connection.scopes.includes('Mail.Send');
  const writeAccess = connection.scopes.includes('Calendars.ReadWrite');
  const selected = results?.items.find((result) => result.id === item);
  const editable =
    selected?.type === 'singleInstance' &&
    selected.isOrganizer &&
    !selected.isAllDay &&
    !selected.isCancelled;
  const names: Record<Action, string> = {
    import: l('Karte übernehmen', 'Import card'),
    draft: l('Outlook-Entwurf erstellen', 'Create Outlook draft'),
    send: l('E-Mail senden', 'Send email'),
    create: l('Einzeltermin erstellen', 'Create event'),
    move: l('Einzeltermin verschieben', 'Move event'),
    cancel: l('Einzeltermin absagen', 'Cancel event'),
  };
  const statuses: Record<string, string> = {
    free: l('Frei', 'Free'),
    tentative: l('Mit Vorbehalt', 'Tentative'),
    busy: l('Beschäftigt', 'Busy'),
    oof: l('Abwesend', 'Out of office'),
    workingElsewhere: l('Anderer Arbeitsort', 'Working elsewhere'),
    unknown: l('Unbekannt', 'Unknown'),
  };
  const failureText = (error: unknown) => {
    if (error instanceof ApiRequestError) {
      if (error.code.startsWith('outlook.')) return errorText(t, error);
      if (error.status === 401)
        return l(
          'Anmeldung abgelaufen. Erneut anmelden oder Microsoft verbinden.',
          'Sign-in expired. Sign in again or reconnect Microsoft.',
        );
      if (error.status === 403)
        return l(
          'Die benötigte Berechtigung fehlt oder wurde entzogen.',
          'The required permission is missing or has been removed.',
        );
      if (error.status === 409)
        return l(
          'Die Vorschau ist veraltet. Erneut prüfen.',
          'The preview has expired or changed. Review it again.',
        );
      if (error.status === 429)
        return l(
          'Microsoft begrenzt Anfragen. Später erneut versuchen.',
          'Microsoft is throttling requests. Try again later.',
        );
      if (error.status === 0)
        return l(
          'Verbindung unterbrochen. Status prüfen.',
          'Connection interrupted. Check the status.',
        );
    }
    if (error instanceof RangeError)
      return l('Gültige Anfangs- und Endzeit eingeben.', 'Enter valid start and end times.');
    return errorText(t, error);
  };
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setFailure('');
    setStatus('');
    try {
      await work();
    } catch (error) {
      setFailure(failureText(error));
    } finally {
      setBusy(false);
    }
  }
  const dates = () => ({ start: utc(start), end: utc(end) });
  const load = () =>
    run(async () => {
      setItem('');
      setDraft('');
      setResults(undefined);
      setResults(
        await post<Read>('read', {
          connection: connection.id,
          service,
          ...(mail ? {} : { range: dates() }),
        }),
      );
    });
  const review = (action: Action, fields: () => Record<string, unknown>) =>
    run(async () => {
      const input = { action, connection: connection.id, ...fields() };
      setPreview({ input, value: await post<Preview>('preview', input) });
    });
  const confirm = () => {
    if (!preview) return;
    setPreview(undefined);
    void run(async () => {
      const result = await post<{ state: string; draft?: string; card?: string }>('confirm', {
        id: preview.value.id,
        input: preview.input,
      });
      if (result.draft) setDraft(result.draft);
      if (preview.input.action === 'send') {
        setDraft('');
        setResults(undefined);
        setItem('');
      }
      if (!mail) setResults(undefined);
      setStatus(
        result.card
          ? l(`Karte ${result.card} übernommen.`, `Imported card ${result.card}.`)
          : result.draft
            ? l('Der Entwurf ist in Outlook gespeichert.', 'Draft saved in Outlook.')
            : preview.input.action === 'send'
              ? l(
                  'Microsoft hat den Versand angenommen. Die Zustellung ist offen.',
                  'Microsoft accepted the message. Delivery is unconfirmed.',
                )
              : l(
                  'Microsoft hat die Kalenderänderung bestätigt.',
                  'Microsoft confirmed the calendar change.',
                ),
      );
    });
  };
  return (
    <>
      <p>
        {mail
          ? l(
              `Lesen ${read ? 'freigegeben' : 'gesperrt'} · Entwurf ${draftAccess ? 'freigegeben' : 'gesperrt'} · Versand ${sendAccess ? 'freigegeben' : 'gesperrt'}`,
              `Read ${read ? 'granted' : 'blocked'} · Draft ${draftAccess ? 'granted' : 'blocked'} · Send ${sendAccess ? 'granted' : 'blocked'}`,
            )
          : l(
              `Lesen ${read ? 'freigegeben' : 'gesperrt'} · Ändern ${writeAccess ? 'freigegeben' : 'gesperrt'}`,
              `Read ${read ? 'granted' : 'blocked'} · Write ${writeAccess ? 'granted' : 'blocked'}`,
            )}
      </p>
      <fieldset disabled={busy || !read} className="space-y-3">
        {!mail && (
          <div className="flex flex-wrap gap-3">
            <label>
              {l('Beginn (UTC)', 'Start (UTC)')}{' '}
              <input
                type="datetime-local"
                value={start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label>
              {l('Ende (UTC)', 'End (UTC)')}{' '}
              <input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} />
            </label>
          </div>
        )}
        <button type="button" className="btn" onClick={() => void load()}>
          {mail ? l('Posteingang laden', 'Load inbox') : l('Zeitraum abrufen', 'Load time range')}
        </button>
        {results && (
          <>
            {results.pending && (
              <p role="alert">
                {l(
                  'Anbieterwirkung unklar. Weitere Schreibzugriffe sind gesperrt.',
                  'The provider outcome is unknown. Further writes are blocked.',
                )}
              </p>
            )}
            {results.truncated && (
              <p>
                {l(
                  'Die Liste enthält die erste Ergebnisseite.',
                  'The list shows the first page of results.',
                )}
              </p>
            )}
            {results.items.length ? (
              <label className="block">
                {mail ? l('E-Mail', 'Email') : l('Termin', 'Event')}{' '}
                <select value={item} onChange={(e) => setItem(e.target.value)}>
                  <option value="">{l('Auswählen', 'Select')}</option>
                  {results.items.map((row) => (
                    <option key={row.id} value={row.id}>
                      {[
                        row.subject || l('Ohne Titel', 'Untitled'),
                        `${eventTime(row.start?.dateTime ?? row.receivedDateTime)} UTC`,
                        row.showAs && statuses[row.showAs],
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>{l('Keine Ergebnisse.', 'No results.')}</p>
            )}
          </>
        )}
        {mail ? (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <label>
                {l('Projekt', 'Project')}{' '}
                <select value={project} onChange={(e) => setProject(e.target.value)}>
                  <option value="">{l('Auswählen', 'Select')}</option>
                  {projects.data?.projects
                    .filter((row) => !row.archived)
                    .map((row) => (
                      <option key={row.id} value={row.id}>
                        {row.name}
                      </option>
                    ))}
                </select>
              </label>
              <button
                type="button"
                className="btn"
                disabled={!item || !project}
                onClick={() => void review('import', () => ({ message: item, project }))}
              >
                {names.import}
              </button>
            </div>
            {projects.error && <p role="alert">{failureText(projects.error)}</p>}
            <fieldset disabled={!item || !draftAccess || !!results?.pending} className="space-y-2">
              <legend>{l('Entwurf', 'Draft')}</legend>
              <label className="block">
                {l('Empfänger', 'Recipient')}{' '}
                <input
                  type="email"
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                />
              </label>
              <label className="block">
                {l('Betreff', 'Subject')}{' '}
                <input
                  value={subject}
                  maxLength={255}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </label>
              <label className="block">
                {l('Inhalt', 'Message')}{' '}
                <textarea
                  value={content}
                  maxLength={10000}
                  onChange={(e) => setContent(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn"
                disabled={!recipient || !subject || !content}
                onClick={() =>
                  void review('draft', () => ({ message: item, recipient, subject, content }))
                }
              >
                {names.draft}
              </button>
            </fieldset>
            {results?.drafts && results.drafts.length > 0 && (
              <label className="block">
                {l('Gespeicherten Entwurf prüfen', 'Review saved draft')}{' '}
                <select
                  className="max-w-full"
                  value={results.drafts.some((d) => d.id === draft) ? draft : ''}
                  onChange={(e) => setDraft(e.target.value)}
                >
                  <option value="">{l('Auswählen', 'Select')}</option>
                  {results.drafts.map((d, i) => (
                    <option key={d.id} value={d.id}>
                      {i + 1} · {new Date(d.created).toLocaleString(i18n.resolvedLanguage)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {draft && (
              <button
                type="button"
                className="btn"
                disabled={!sendAccess || !draftAccess || !!results?.pending}
                onClick={() => void review('send', () => ({ draft }))}
              >
                {names.send}
              </button>
            )}
          </>
        ) : (
          <>
            <fieldset disabled={!writeAccess || !!results?.pending} className="space-y-2">
              <legend>{l('Einzeltermin', 'Single event')}</legend>
              <label className="block">
                {l('Betreff', 'Subject')}{' '}
                <input
                  value={subject}
                  maxLength={255}
                  onChange={(e) => setSubject(e.target.value)}
                />
              </label>
              <label className="block">
                {l(
                  'Teilnehmer (E-Mail-Adressen, kommagetrennt)',
                  'Attendees (comma-separated email addresses)',
                )}{' '}
                <input value={attendees} onChange={(e) => setAttendees(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn"
                  disabled={!subject || !start || !end}
                  onClick={() =>
                    void review('create', () => ({
                      ...dates(),
                      subject,
                      attendees: attendees
                        .split(',')
                        .map((entry) => entry.trim())
                        .filter(Boolean),
                    }))
                  }
                >
                  {names.create}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!editable || !start || !end}
                  onClick={() => void review('move', () => ({ ...dates(), event: item }))}
                >
                  {names.move}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!editable}
                  onClick={() => void review('cancel', () => ({ event: item }))}
                >
                  {names.cancel}
                </button>
              </div>
            </fieldset>
            {selected && !editable && (
              <p>
                {l(
                  'Änderungen sind für selbst organisierte Einzeltermine verfügbar.',
                  'Changes are available for single events you organize.',
                )}
              </p>
            )}
          </>
        )}
      </fieldset>
      {busy && <p role="status">{t('common:loading')}</p>}
      {status && <p role="status">{status}</p>}
      {failure && <p role="alert">{failure}</p>}
      {preview && (
        <Dialog title={names[preview.value.action]} onClose={() => setPreview(undefined)}>
          <div className="space-y-3 break-words">
            {preview.value.project && (
              <p>
                {preview.value.project} · {preview.value.title}
              </p>
            )}
            {preview.value.excerpt && <p>{preview.value.excerpt}</p>}
            {preview.value.action === 'import' && (
              <p>
                {l(
                  'Die Karte übernimmt Betreff und Quellenbezug.',
                  'The card stores the subject and source reference.',
                )}
              </p>
            )}
            {preview.value.recipient && (
              <p>
                {l('Empfänger', 'Recipient')}
                {' · '}
                {preview.value.recipient}
              </p>
            )}
            {preview.value.subject && (
              <p>
                {l('Betreff', 'Subject')}
                {' · '}
                {preview.value.subject}
              </p>
            )}
            {preview.value.content && (
              <p className="whitespace-pre-wrap">{preview.value.content}</p>
            )}
            {preview.value.recipient && (
              <p>{l('Anhänge sind ausgeschlossen.', 'Attachments are excluded.')}</p>
            )}
            {preview.value.start && (
              <p>
                {eventTime(preview.value.start)} – {eventTime(preview.value.end)} UTC
              </p>
            )}
            {preview.value.attendees && (
              <p>
                {l('Teilnehmer', 'Attendees')}
                {' · '}
                {preview.value.attendees.join(', ') || l('Keine', 'None')}
              </p>
            )}
            {preview.value.conflicts && (
              <>
                <p>{l('Überschneidungen im eigenen Kalender', 'Conflicts in your calendar')}</p>
                {preview.value.conflicts.length ? (
                  <ul>
                    {preview.value.conflicts.map((conflict, i) => (
                      <li key={`${conflict.start}-${i}`}>
                        {eventTime(conflict.start)} – {eventTime(conflict.end)} UTC ·{' '}
                        {statuses[conflict.status] ?? conflict.status}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{l('Keine gefunden.', 'None found.')}</p>
                )}
              </>
            )}
            <button type="button" className="btn primary" onClick={confirm}>
              {l('Bestätigen', 'Confirm')}
              {' · '}
              {names[preview.value.action]}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

export function Outlook() {
  const { t, i18n } = useTranslation();
  const en = i18n.resolvedLanguage?.startsWith('en');
  const l = (de: string, eng: string) => (en ? eng : de);
  const [account, setAccount] = useState('');
  const connections = useQuery({
    queryKey: ['graph-connections'],
    queryFn: () => api<{ enabled: boolean; connections: PublicConnection[] }>('/graph/connections'),
    enabled: !isPractice,
  });
  if (isPractice || connections.data?.enabled === false) return null;
  const accounts = (connections.data?.connections ?? []).filter(
    (row) => row.config['service'] === 'mail' || row.config['service'] === 'calendar',
  );
  const selected = accounts.find((row) => row.id === account);
  const serviceName = (service: unknown) =>
    service === 'mail' ? 'Outlook Mail' : l('Outlook-Kalender', 'Outlook Calendar');
  return (
    <section className="outlook-panel space-y-3">
      <h2>Outlook</h2>
      {connections.isPending && <p role="status">{t('common:loading')}</p>}
      {connections.error && <p role="alert">{errorText(t, connections.error)}</p>}
      {connections.isSuccess && !accounts.length && (
        <p>
          {l(
            'Verbinde zuerst Outlook Mail oder Kalender unter Microsoft Graph.',
            'Connect Outlook Mail or Calendar under Microsoft Graph first.',
          )}
        </p>
      )}
      {!!accounts.length && (
        <label>
          {l('Verbindung', 'Connection')}{' '}
          <select value={account} onChange={(event) => setAccount(event.target.value)}>
            <option value="">{l('Auswählen', 'Select')}</option>
            {accounts.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {serviceName(entry.config['service'])} · {entry.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {selected && (
        <OutlookService
          key={`${selected.id}-${String(selected.config['grant_revision'])}`}
          connection={selected}
          service={selected.config['service'] as Service}
        />
      )}
    </section>
  );
}
