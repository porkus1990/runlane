import { queryOptions } from '@tanstack/react-query';
import { api } from '../lib/api.ts';

export interface Diagnostics {
  schema: 1;
  checkedAt: string;
  system: {
    version: string | null;
    revision: string | null;
    node: string | null;
    platform: string;
    environment: string;
    db: string;
    git: string;
    gitVersion: string | null;
    freeBytes: number | null;
    backupEnabled: boolean;
    lastBackupAt: string | null;
    backupState: string;
  };
  agents: { executor: string; online: number; busy: number; offline: number; login: string }[];
  runs24h: Record<string, number> | null;
  tokens?: { unlimited: number; globalWrite: number; globalRunner?: number; expiringSoon: number };
  notificationsFailed24h?: number;
  membersWithoutAccess?: number;
  storage?: { project: string; files: number; bytes: number }[];
  notices: string[];
}

export const diagnosticsQuery = queryOptions({
  queryKey: ['diagnostics'],
  queryFn: () => api<Diagnostics>('/diagnostics'),
  staleTime: 15_000,
});
