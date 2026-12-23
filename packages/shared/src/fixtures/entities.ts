/** Example records; also usable by tests of other packages and by UI mocks. */
import type {
  ApiToken,
  Approval,
  Attachment,
  AuditLogEntry,
  Card,
  CardComment,
  CardEvent,
  Column,
  Connection,
  Job,
  Plugin,
  Project,
  ProjectRepo,
  Run,
  RunEventRecord,
  Runner,
  Secret,
  Session,
  Setting,
  User,
} from '../index.ts';

const now = '2026-12-12T08:00:00.000Z';
const id = (n: number) => `01JF0000000000000000000${String(n).padStart(3, '0')}`;
const base = (n: number) => ({ id: id(n), created_at: now, updated_at: now });

export const userFixture: User = {
  ...base(1),
  email: 'owner@example.org',
  name: 'Besitzer',
  password_hash: '$argon2id$example',
  role: 'owner',
  must_change_password: false,
  deleted_at: null,
  passkeys: [],
};

export const sessionFixture: Session = {
  ...base(2),
  user_id: userFixture.id,
  token_hash: 'a'.repeat(64),
  expires_at: now,
  last_used_at: now,
  device: 'Firefox / Linux',
  ip_prefix: '192.0.2.0/24',
};

export const apiTokenFixture: ApiToken = {
  project_id: null,
  ...base(3),
  name: 'PC-Runner',
  hash: 'b'.repeat(64),
  scopes: ['runner'],
  last_used_at: null,
  expires_at: null,
};

export const settingFixture: Setting = { ...base(4), key: 'timezone', value: 'Europe/Berlin' };

export const projectFixture: Project = {
  ...base(5),
  slug: 'demo',
  name: 'Demo',
  description: '',
  icon: null,
  color: null,
  archived: false,
  defaults: { executor: 'claude-code', card_movement: { failed: 'todo' } },
  rules: '',
  sort: 'a0',
  next_card_number: 2,
};

export const connectionFixture: Connection = {
  ...base(6),
  type: 'github',
  name: 'GitHub',
  config: {},
  secret_ref: id(7),
  status: 'unchecked',
  scopes: [],
  last_checked_at: null,
};

export const secretFixture: Secret = {
  ...base(7),
  ciphertext: 'Y2lwaGVy',
  iv: 'aXY=',
  tag: 'dGFn',
  key_version: 1,
};

export const projectRepoFixture: ProjectRepo = {
  ...base(8),
  project_id: projectFixture.id,
  connection_id: connectionFixture.id,
  provider: 'github',
  owner: 'example',
  name: 'demo',
  default_branch: 'main',
  local_path: null,
  runner_paths: {},
  primary: true,
};

export const columnFixture: Column = {
  ...base(9),
  project_id: projectFixture.id,
  name: 'Umsetzung',
  sort: 'a0',
  role: 'running',
  wip_limit: null,
  trigger: { on_enter: 'start_run', only_kinds: ['code', 'action'], require_ready: true },
  collapsed: false,
};

export const cardFixture: Card = {
  ...base(10),
  project_id: projectFixture.id,
  column_id: columnFixture.id,
  number: 1,
  title: 'Funktion X mit Test',
  body: 'Beschreibung',
  kind: 'code',
  custom_kind: null,
  fields: {},
  priority: 'mittel',
  labels: ['demo'],
  assignee: 'agent:standard',
  agent_config: { model: 'auto', approval_level: 'external' },
  acceptance: '- Test ist grün',
  depends_on: [],
  schedule: { cron: '0 8 * * 1', tz: 'Europe/Berlin', until: null },
  due_at: null,
  sort: 'a0',
  external_ref: null,
  branch: null,
  pr: null,
  archived: false,
};

export const cardCommentFixture: CardComment = {
  ...base(11),
  card_id: cardFixture.id,
  author: `user:${userFixture.id}`,
  body: 'Bitte mit Test.',
  kind: 'comment',
};

export const cardEventFixture: CardEvent = {
  ...base(12),
  card_id: cardFixture.id,
  type: 'moved',
  actor: 'system',
  payload: { to: columnFixture.id },
};

export const runnerFixture: Runner = {
  ...base(13),
  name: 'PC-Runner',
  kind: 'remote',
  token_id: apiTokenFixture.id,
  capabilities: { executors: ['claude-code'], os: 'linux', tools: ['git', 'gh'], labels: [] },
  limits: { max_parallel: 2, resources: { 'flutter-build': 1 } },
  status: 'offline',
  last_seen_at: null,
  version: null,
};

export const runFixture: Run = {
  ...base(14),
  card_id: cardFixture.id,
  attempt: 1,
  status: 'queued',
  runner_id: null,
  executor: 'claude-code',
  model: null,
  prompt: 'Setze die Karte um.',
  workdir: null,
  branch: null,
  started_at: null,
  finished_at: null,
  exit_reason: null,
  usage: null,
  result: null,
  session_ref: null,
  parent_run_id: null,
};

export const runEventFixture: RunEventRecord = {
  ...base(15),
  run_id: runFixture.id,
  seq: 0,
  type: 'message',
  payload: { role: 'assistant', text: 'Ich beginne.' },
};

export const approvalFixture: Approval = {
  ...base(16),
  run_id: runFixture.id,
  card_id: cardFixture.id,
  kind: 'plan',
  request: { plan: '1. Test schreiben' },
  status: 'pending',
  decided_by: null,
  decided_at: null,
  note: null,
  expires_at: null,
};

export const jobFixture: Job = {
  ...base(17),
  type: 'run.dispatch',
  payload: {},
  run_at: now,
  lease_until: null,
  attempts: 0,
  last_error: null,
  run_id: runFixture.id,
};

export const attachmentFixture: Attachment = {
  ...base(18),
  card_id: cardFixture.id,
  run_id: null,
  filename: 'bild.png',
  mime_type: 'image/png',
  size: 1,
  sha256: 'c'.repeat(64),
  path: 'attachments/bild.png',
};

export const pluginFixture: Plugin = {
  ...base(19),
  plugin_id: 'gmail',
  version: '1.0.0',
  source: 'builtin',
  location: null,
  enabled: false,
  config: {},
  granted_permissions: [],
};

export const auditLogFixture: AuditLogEntry = {
  ...base(20),
  actor: 'system',
  action: 'auth.login',
  target: null,
  details: {},
};
