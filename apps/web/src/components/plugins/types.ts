/** Shapes of `/api/plugins`; see apps/server/src/plugins/service.ts. */
export interface PluginDescription {
  plugin_id: string;
  name: string;
  version: string;
  digest: string;
  code_digest: string | null;
  resolved_location: string | null;
  tools: {
    id: string;
    effect: 'read' | 'internal' | 'external';
    approval_preview: string | null;
  }[];
  permissions: string[];
  connections: { type: string; scopes?: string[]; label?: string }[];
  card_kinds: { id: string; label: string }[];
  server: { command: string; env: string[] } | { url: string } | null;
  ui: { slot: 'page' | 'project-tab' | 'card-panel'; entry: string; kinds?: string[] }[];
}

export interface PluginView {
  source: 'builtin' | 'local-path' | 'npm' | 'git';
  location: string | null;
  installed: boolean;
  enabled: boolean;
  problem: { code: 'invalid' | 'changed' | 'code_changed' | 'blocked'; message: string } | null;
  plugin_id: string;
  description: PluginDescription | null;
}

export const pluginsQuery = { queryKey: ['plugins'] };
