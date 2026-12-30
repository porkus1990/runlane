import { automationRepository } from './automation.ts';
import { costRepository } from './costs.ts';
import { eventMarkRepository } from './event-marks.ts';
import { accessRepository } from './access.ts';
import type { Db } from '../database.ts';
import { apiTokenRepository } from './api-tokens.ts';
import { approvalRepository } from './approvals.ts';
import { attachmentRepository } from './attachments.ts';
import { auditLogRepository } from './audit-log.ts';
import { authPendingRepository } from './auth-pending.ts';
import { cardCommentRepository } from './card-comments.ts';
import { cardEventRepository } from './card-events.ts';
import { cardRepository } from './cards.ts';
import { columnRepository } from './columns.ts';
import { connectionRepository } from './connections.ts';
import { jobRepository } from './jobs.ts';
import { loginAttemptRepository } from './login-attempts.ts';
import { notificationDeliveryRepository } from './notification-deliveries.ts';
import { notificationPrefRepository } from './notification-prefs.ts';
import { pushDeviceRepository } from './push-devices.ts';
import { passwordResetRepository } from './password-resets.ts';
import { pluginRepository } from './plugins.ts';
import { projectRepoRepository } from './project-repos.ts';
import { projectRepository } from './projects.ts';
import {
  knowledgeRepository,
  planRepository,
  planningOperationRepository,
  runKnowledgeRepository,
} from './planning.ts';
import { retentionRepository } from './retention.ts';
import { runEventRepository } from './run-events.ts';
import { runMessageRepository } from './run-messages.ts';
import { runnerPairingRepository } from './runner-pairings.ts';
import { runnerRepository } from './runners.ts';
import { runRepository } from './runs.ts';
import { secretRepository } from './secrets.ts';
import { sessionRepository } from './sessions.ts';
import { settingRepository } from './settings.ts';
import { syncBoardRepository } from './sync-boards.ts';
import { syncConflictRepository } from './sync-conflicts.ts';
import { syncItemRepository } from './sync-items.ts';
import { syncLinkRepository } from './sync-links.ts';
import { syncOutboxRepository } from './sync-outbox.ts';
import { syncRunRepository } from './sync-runs.ts';
import { syncSourceRepository } from './sync-sources.ts';
import { userRepository } from './users.ts';

/** All repositories bound to one database (or transaction). */
export function createRepositories(db: Db) {
  return {
    automation: automationRepository(db),
    access: accessRepository(db),
    apiTokens: apiTokenRepository(db),
    approvals: approvalRepository(db),
    attachments: attachmentRepository(db),
    auditLog: auditLogRepository(db),
    authPending: authPendingRepository(db),
    cardComments: cardCommentRepository(db),
    cardEvents: cardEventRepository(db),
    cards: cardRepository(db),
    columns: columnRepository(db),
    connections: connectionRepository(db),
    costs: costRepository(db),
    eventMarks: eventMarkRepository(db),
    jobs: jobRepository(db),
    loginAttempts: loginAttemptRepository(db),
    notificationDeliveries: notificationDeliveryRepository(db),
    notificationPrefs: notificationPrefRepository(db),
    pushDevices: pushDeviceRepository(db),
    passwordResets: passwordResetRepository(db),
    plugins: pluginRepository(db),
    projectRepos: projectRepoRepository(db),
    projects: projectRepository(db),
    plans: planRepository(db),
    knowledge: knowledgeRepository(db),
    planningOperations: planningOperationRepository(db),
    runKnowledge: runKnowledgeRepository(db),
    retention: retentionRepository(db),
    runEvents: runEventRepository(db),
    runMessages: runMessageRepository(db),
    runnerPairings: runnerPairingRepository(db),
    runners: runnerRepository(db),
    runs: runRepository(db),
    secrets: secretRepository(db),
    sessions: sessionRepository(db),
    settings: settingRepository(db),
    syncBoards: syncBoardRepository(db),
    syncConflicts: syncConflictRepository(db),
    syncItems: syncItemRepository(db),
    syncLinks: syncLinkRepository(db),
    syncOutbox: syncOutboxRepository(db),
    syncRuns: syncRunRepository(db),
    syncSources: syncSourceRepository(db),
    users: userRepository(db),
  };
}
export type Repositories = ReturnType<typeof createRepositories>;
