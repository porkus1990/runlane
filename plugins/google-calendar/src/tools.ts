import { z } from 'zod';
import { defineTool, type PluginServerOptions } from '@werkbank/plugin-sdk';
import {
  createEvent,
  deleteEvent,
  listEvents,
  moveEvent,
  previewEvent,
  readEvent,
  type CalendarClient,
} from './calendar.ts';

const resourceId = z
  .string()
  .min(1)
  .max(300)
  .refine((value) => value !== '.' && value !== '..');
const calendarId = resourceId.describe(
  'Kalender-ID; Standard ist der Hauptkalender. / Calendar ID; defaults to the primary calendar.',
);
const timestamp = z.iso.datetime({ offset: true });
const moment = z
  .union([z.iso.date(), z.iso.datetime({ offset: true, local: true })])
  .describe(
    'Datum oder RFC3339-Zeit; Ortszeit braucht time_zone. / Date or RFC3339 time; local time requires time_zone.',
  );
const windowFields = {
  start: moment,
  end: moment,
  time_zone: z
    .string()
    .max(60)
    .optional()
    .describe('IANA-Zeitzone / IANA time zone (Europe/Berlin)'),
};
const eventFields = {
  title: z.string().min(1).max(500),
  ...windowFields,
  location: z.string().max(500).optional(),
  description: z.string().max(8000).optional(),
  attendees: z
    .array(z.email())
    .max(50)
    .optional()
    .describe('Einladungen per E-Mail / Invitations by email'),
  calendar_id: calendarId.optional(),
  operation_id: z
    .string()
    .min(1)
    .max(150)
    .optional()
    .describe('Stabile Vorgangs-ID / Stable operation ID'),
};
const targetFields = { calendar_id: calendarId, event_id: resourceId };
const versionedFields = {
  ...targetFields,
  expected_revision: z
    .string()
    .regex(/^"[\x21\x23-\x7e]{1,250}"$/)
    .describe('Unveränderte Revision aus read_event / Exact revision from read_event'),
};

export function calendarPlugin(client: CalendarClient): PluginServerOptions {
  return {
    name: 'google-calendar',
    version: '1.0.0',
    tools: [
      defineTool({
        name: 'google-calendar.list_events',
        effect: 'read',
        description: 'Listet Termine und Kalenderrechte. / Lists events and calendar permissions.',
        input: z.strictObject({
          from: timestamp,
          to: timestamp,
          query: z.string().max(200).optional(),
          max_results: z.number().int().min(1).max(50).default(20),
          calendar_id: calendarId.default('primary'),
        }),
        run: (input) => listEvents(client, input),
      }),
      defineTool({
        name: 'google-calendar.read_event',
        effect: 'read',
        description:
          'Zeigt Termin, Teilnehmer, Zeit, Serientyp und Revision. / Shows event, attendees, time, recurrence type and revision.',
        input: z.strictObject(targetFields),
        run: (input) => readEvent(client, input),
      }),
      defineTool({
        name: 'google-calendar.preview_event',
        effect: 'read',
        description:
          'Prüft Dauer, Zeitzone, Teilnehmer und Konflikte vor Erstellung. / Checks duration, time zone, attendees and conflicts before creation.',
        input: z.strictObject(eventFields),
        run: (input) => previewEvent(client, input),
      }),
      defineTool({
        name: 'google-calendar.create_event',
        effect: 'external',
        description:
          'Legt nach Einzelbestätigung einen konfliktfreien Einzeltermin an und versendet Einladungen. / Creates a conflict-free standalone event and sends invitations after individual approval.',
        input: z.strictObject(eventFields),
        run: (input) => createEvent(client, input),
      }),
      defineTool({
        name: 'google-calendar.move_event',
        effect: 'external',
        description:
          'Verschiebt nach Einzelbestätigung einen Einzeltermin mit gültiger Revision und benachrichtigt Teilnehmer. / Moves a standalone event with a matching revision and notifies attendees after individual approval.',
        input: z.strictObject({ ...versionedFields, ...windowFields }),
        run: (input) => moveEvent(client, input),
      }),
      defineTool({
        name: 'google-calendar.delete_event',
        effect: 'external',
        description:
          'Entfernt nach Einzelbestätigung einen Einzeltermin mit gültiger Revision und benachrichtigt Teilnehmer. / Removes a standalone event with a matching revision and notifies attendees after individual approval.',
        input: z.strictObject(versionedFields),
        run: (input) => deleteEvent(client, input),
      }),
    ],
  };
}
