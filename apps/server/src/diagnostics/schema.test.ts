import { describe, expect, test } from 'vitest';
import { diagnosticsExportSchema, diagnosticsSchema, type Diagnostics } from './schema.ts';
import { exportDiagnostics } from './report.ts';

const fixture = {
  schema: 1,
  checkedAt: '2026-01-02T12:00:00.000Z',
  system: {
    version: '0.1.0-alpha.1',
    revision: null,
    node: '22.18.0',
    platform: 'linux',
    environment: 'container',
    db: 'ok',
    git: 'ok',
    gitVersion: '2.45.0',
    freeBytes: 3200000000,
    backupEnabled: true,
    lastBackupAt: null,
    backupState: 'unknown',
  },
  agents: [
    { executor: 'codex-cli', online: 0, busy: 0, offline: 1, login: 'unknown' },
    { executor: 'claude-code', online: 0, busy: 0, offline: 0, login: 'unavailable' },
  ],
  runs24h: { succeeded: 4, failed: 1, timed_out: 0, cancelled: 0 },
  tokens: { unlimited: 0, globalWrite: 0, globalRunner: 0, expiringSoon: 0 },
  notices: ['backup_missing', 'runner_offline'],
} satisfies Diagnostics;

describe('contract D', () => {
  const cases: Record<string, (snapshot: Diagnostics) => void> = {
    'incomplete backup': () => {},
    WSL: (snapshot) => {
      snapshot.system.environment = 'wsl';
    },
    'Docker without CLI': (snapshot) => {
      snapshot.agents[0]!.login = 'unavailable';
      snapshot.agents[0]!.offline = 0;
      snapshot.notices = ['cli_missing'];
    },
    'remote only': (snapshot) => {
      snapshot.agents[0]!.online = 1;
      snapshot.agents[1]!.login = 'unknown';
      snapshot.runs24h = null;
    },
  };
  test.each(Object.entries(cases))('validates %s', (_name, update) => {
    const snapshot: Diagnostics = structuredClone(fixture);
    update(snapshot);
    expect(diagnosticsSchema.parse(snapshot)).toEqual(snapshot);
    expect(diagnosticsExportSchema.parse(exportDiagnostics(snapshot))).not.toHaveProperty('agents');
  });

  test('rejects notices that repeat or arrive out of order', () => {
    for (const notices of [
      ['backup_missing', 'backup_missing'],
      ['runner_offline', 'backup_missing'],
    ]) {
      expect(diagnosticsSchema.safeParse({ ...fixture, notices }).success).toBe(false);
    }
  });

  test('accepts issue sync and token notices together, in contract order', () => {
    const ok = ['issue_sync_truncated', 'issue_sync_paused', 'tokens_unlimited', 'tokens_expiring'];
    expect(diagnosticsSchema.safeParse({ ...fixture, notices: ok }).success).toBe(true);
    const swapped = ['tokens_unlimited', 'issue_sync_paused'];
    expect(diagnosticsSchema.safeParse({ ...fixture, notices: swapped }).success).toBe(false);
  });

  test('accepts the members notice after the notification notice and keeps the export free of counts', () => {
    const ok = ['notifications_failed', 'members_without_access'];
    expect(
      diagnosticsSchema.safeParse({ ...fixture, notices: ok, membersWithoutAccess: 2 }).success,
    ).toBe(true);
    expect(diagnosticsSchema.safeParse({ ...fixture, notices: [...ok].reverse() }).success).toBe(
      false,
    );
    const exported = exportDiagnostics({
      ...structuredClone(fixture),
      notices: ['members_without_access'],
    });
    expect(exported).not.toHaveProperty('membersWithoutAccess');
    expect(diagnosticsExportSchema.parse(exported).notices).toEqual(['members_without_access']);
  });

  test('rejects unknown fields, negative counts and unrecognized login states', () => {
    expect(diagnosticsSchema.safeParse({ ...fixture, host: 'synthetic' }).success).toBe(false);
    expect(
      diagnosticsSchema.safeParse({ ...fixture, runs24h: { ...fixture.runs24h, failed: -1 } })
        .success,
    ).toBe(false);
    const snapshot: Diagnostics = structuredClone(fixture);
    snapshot.agents.reverse();
    expect(diagnosticsSchema.safeParse(snapshot).success).toBe(false);
    expect(
      diagnosticsSchema.safeParse({
        ...fixture,
        agents: [fixture.agents[0], { ...fixture.agents[1], login: 'apiKey' }],
      }).success,
    ).toBe(false);
    expect(
      diagnosticsExportSchema.safeParse({ ...exportDiagnostics(fixture), account: 'synthetic' })
        .success,
    ).toBe(false);
  });
});
