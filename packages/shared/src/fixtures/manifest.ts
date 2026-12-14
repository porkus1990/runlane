/** The manifest example from PLAN 9.2. */
export const gmailManifestFixture = {
  id: 'gmail',
  name: 'Gmail',
  version: '1.0.0',
  werkbank: '>=1.0 <2',
  connections: [
    {
      type: 'google',
      scopes: [
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.send',
      ],
    },
  ],
  mcp: {
    command: 'node',
    args: ['./mcp.ts'],
    env: { GOOGLE_TOKEN: '${connection.google.access_token}' },
  },
  tools: {
    'gmail.search': { effect: 'read' },
    'gmail.create_draft': { effect: 'internal' },
    'gmail.send': { effect: 'external', approval_preview: 'email' },
  },
  card_kinds: [
    {
      id: 'email',
      label: 'E-Mail',
      fields: [
        { id: 'to', type: 'text' },
        { id: 'subject', type: 'text' },
        { id: 'intent', type: 'markdown' },
      ],
      default_tools: ['gmail.search', 'gmail.create_draft', 'gmail.send'],
      approval_level: 'external',
    },
  ],
  ui: [{ slot: 'card-panel', entry: './ui.js', kinds: ['email'] }],
  permissions: ['network:googleapis.com'],
};
