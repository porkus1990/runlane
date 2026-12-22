/** A catalogue is descriptive. It never grants access or turns a probe into a write permission. */
export const BOUNDED_SOURCES: readonly string[] = [
  'figma',
  'asana',
  'trello',
  'clickup',
  'confluence',
  'zendesk',
  'freshdesk',
  'hubspot',
  'stripe',
  'azure_devops',
];
export type AccessMode =
  | 'read'
  | 'comment'
  | 'publish'
  | 'message'
  | 'event'
  | 'calendar'
  | 'monitor'
  | 'hook'
  | 'payment'
  | 'test'
  | 'none';
type Adapter = {
  name: string;
  connection: string;
  endpoint: string;
  access: AccessMode[];
  localTest?: string | undefined;
};
function adapter(
  name: string,
  connection = '',
  endpoint = '',
  access: AccessMode[] = ['none'],
  localTest?: string,
): Adapter {
  return { name, connection, endpoint, access, localTest };
}
const flow = 'apps/server/src/flows/flows.test.ts';
const hosted = 'apps/server/src/git/hosted.test.ts';
const webhooks = 'apps/server/src/automation/webhooks.test.ts';
const bounded = (name: string, key: string, api: string) =>
  adapter(name, key, api, ['read'], 'apps/server/src/flows/selected.test.ts');
const rows: Adapter[] = [
  adapter(
    'GitHub App',
    'github_app',
    'GitHub REST',
    ['read', 'publish', 'event'],
    'apps/server/src/git/github-app.test.ts',
  ),
  adapter('GitLab', 'gitlab', 'REST v4', ['read', 'publish'], hosted),
  adapter('Gitea', 'gitea', 'API v1', ['read', 'publish'], hosted),
  adapter('Forgejo', 'gitea', 'API v1', ['read', 'publish'], hosted),
  adapter('n8n Cloud', 'n8n', 'Webhook', ['hook', 'event'], webhooks),
  adapter('Webhooks', 'automation_webhook', 'HMAC-SHA256', ['hook', 'event'], webhooks),
  adapter('Linear', 'linear', 'GraphQL', ['read', 'comment'], flow),
  adapter('Jira Cloud', 'jira', 'REST v3', ['read', 'comment'], flow),
  adapter('Sentry', 'sentry', 'API v0', ['read'], flow),
  adapter('Gmail', 'google', 'API v1', ['read', 'message'], 'plugins/gmail/src/gmail.test.ts'),
  adapter(
    'Google Calendar',
    'google',
    'API v3',
    ['read', 'calendar'],
    'plugins/google-calendar/src/calendar.test.ts',
  ),
  adapter('Google Drive', 'google', 'API v3', ['read'], flow),
  adapter('Google Docs', 'google', 'API v1', ['read'], 'apps/server/src/flows/documents.test.ts'),
  adapter('Notion', 'notion', 'API v1', ['read'], 'apps/server/src/flows/documents.test.ts'),
  adapter('Slack', 'slack', 'Web API', ['message'], flow),
  adapter('Microsoft Teams', 'teams', 'Graph v1.0', ['message'], flow),
  bounded('Figma', 'figma', 'REST v1'),
  adapter(
    'Microsoft Graph',
    'microsoft_graph',
    'Graph v1.0',
    ['read'],
    'apps/server/src/connections/graph.test.ts',
  ),
  adapter(
    'Outlook Mail',
    'microsoft_graph',
    'Graph v1.0',
    ['read', 'message'],
    'apps/server/src/graph/outlook.test.ts',
  ),
  adapter(
    'Outlook Calendar',
    'microsoft_graph',
    'Graph v1.0',
    ['read', 'calendar'],
    'apps/server/src/graph/outlook.test.ts',
  ),
  adapter(
    'OneDrive',
    'microsoft_graph',
    'Graph v1.0',
    ['read'],
    'apps/server/src/flows/graph-files.test.ts',
  ),
  adapter(
    'SharePoint',
    'microsoft_graph',
    'Graph v1.0',
    ['read'],
    'apps/server/src/flows/graph-files.test.ts',
  ),
  adapter('Docker'),
  adapter('Vercel'),
  adapter('Coolify'),
  adapter(
    'Azure DevOps',
    'azure_devops',
    'REST 7.1',
    ['read', 'comment'],
    'apps/server/src/flows/azure.test.ts',
  ),
  bounded('Confluence', 'confluence', 'API v2'),
  adapter('Supabase'),
  adapter(
    'Prometheus',
    'metrics',
    '/metrics',
    ['monitor'],
    'apps/server/src/observability.test.ts',
  ),
  adapter(
    'Grafana',
    'observability',
    'Dashboard API',
    ['monitor', 'event'],
    'apps/server/src/observability.test.ts',
  ),
  adapter(
    'Discord',
    'discord',
    'REST v10',
    ['read', 'message'],
    'apps/server/src/flows/discord.test.ts',
  ),
  bounded('Trello', 'trello', 'API v1'),
  bounded('Asana', 'asana', 'API v1.0'),
  bounded('ClickUp', 'clickup', 'API v2'),
  bounded('Zendesk', 'zendesk', 'API v2'),
  bounded('Freshdesk', 'freshdesk', 'API v2'),
  adapter('Stripe', 'stripe', 'Test · API v1', ['payment', 'event'], flow),
  bounded('HubSpot', 'hubspot', 'CRM v3'),
];
const pair = (n: number) => String(n + 1).padStart(2, '0');
export const CONNECTOR_CATALOG = [
  ...rows.map((entry, i) => ({ ...entry, build: 'K' + pair(i), proof: 'V' + pair(i) })),
  {
    ...adapter('Playwright', 'playwright', 'Chromium', ['test'], 'e2e/review-live.spec.ts'),
    build: 'E03',
    proof: 'E09',
  },
  ...['Web Push', 'ntfy', 'SMTP'].map((name) => ({
    ...adapter(name, 'notifications', '', ['message']),
    build: 'B10',
    proof: 'F06',
  })),
];
