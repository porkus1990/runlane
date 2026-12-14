import { servePlugin } from '@werkbank/plugin-sdk';
import { createGmailClient } from './gmail.ts';
import { gmailPlugin } from './tools.ts';

const token = process.env['GOOGLE_TOKEN'];
if (!token) {
  console.error('GOOGLE_TOKEN fehlt.');
  process.exit(1);
}
servePlugin(gmailPlugin(createGmailClient(token, process.env['GOOGLE_TOKEN_RENEW'])));
