import { servePlugin } from '@werkbank/plugin-sdk';
import { createCalendarClient } from './calendar.ts';
import { calendarPlugin } from './tools.ts';

const token = process.env['GOOGLE_TOKEN'];
if (!token) {
  console.error('GOOGLE_TOKEN fehlt.');
  process.exit(1);
}
servePlugin(calendarPlugin(createCalendarClient(token, process.env['GOOGLE_TOKEN_RENEW'])));
