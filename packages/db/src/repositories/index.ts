import { costRepository } from './costs.ts';
import { accessRepository } from './access.ts';
import type { Db } from '../database.ts';
import { apiTokenRepository } from './api-tokens.ts';
import { approvalRepository } from './approvals.ts';
import { attachmentRepository } from './attachments.ts';
import { auditLogRepository } from './audit-log.ts';
import { cardCommentRepository } from './card-comments.ts';
import { cardEventRepository } from './card-events.ts';
import { cardRepository } from './cards.ts';
import { columnRepository } from './columns.ts';
import { connectionRepository } from './connections.ts';
import { jobRepository } from './jobs.ts';
import { pluginRepository } from './plugins.ts';
import { projectRepoRepository } from './project-repos.ts';
import { projectRepository } from './projects.ts';
import {
  knowledgeRepository,
  planRepository,
  planningOperationRepository,
  runKnowledgeRepository,
} from './planning.ts';
import { runEventRepository } from './run-events.ts';
import { runnerPairingRepository } from './runner-pairings.ts';
import { runnerRepository } from './runners.ts';
import { runRepository } from './runs.ts';
import { secretRepository } from './secrets.ts';
import { sessionRepository } from './sessions.ts';
import { settingRepository } from './settings.ts';
import { userRepository } from './users.ts';

/** All repositories bound to one database (or transaction). */
export function createRepositories(db: Db) {
  return {
    access: accessRepository(db),
    apiTokens: apiTokenRepository(db),
    approvals: approvalRepository(db),
    attachments: attachmentRepository(db),
    auditLog: auditLogRepository(db),
    cardComments: cardCommentRepository(db),
    cardEvents: cardEventRepository(db),
    cards: cardRepository(db),
    columns: columnRepository(db),
    connections: connectionRepository(db),
    costs: costRepository(db),
    jobs: jobRepository(db),
    plugins: pluginRepository(db),
    projectRepos: projectRepoRepository(db),
    projects: projectRepository(db),
    plans: planRepository(db),
    knowledge: knowledgeRepository(db),
    planningOperations: planningOperationRepository(db),
    runKnowledge: runKnowledgeRepository(db),
    runEvents: runEventRepository(db),
    runnerPairings: runnerPairingRepository(db),
    runners: runnerRepository(db),
    runs: runRepository(db),
    secrets: secretRepository(db),
    sessions: sessionRepository(db),
    settings: settingRepository(db),
    users: userRepository(db),
  };
}
export type Repositories = ReturnType<typeof createRepositories>;
