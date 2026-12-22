import { and, asc, desc, eq } from 'drizzle-orm';
import type { Db } from '../database.ts';
import {
  planEdges,
  planHandoffs,
  planRevisions,
  planStepAttempts,
  planSteps,
  planningOperations,
  plans,
  projectKnowledge,
  runKnowledge,
} from '../schema/planning.ts';
import { crud } from './crud.ts';

export function planRepository(db: Db) {
  const base = crud(db, plans);
  const revisions = crud(db, planRevisions);
  const steps = crud(db, planSteps);
  const edges = crud(db, planEdges);
  const attempts = crud(db, planStepAttempts);
  const handoffs = crud(db, planHandoffs);
  return {
    ...base,
    byProject: (projectId: string) => base.list(eq(plans.project_id, projectId), desc(plans.id)),
    revisions,
    revision(planId: string, version: number) {
      return revisions.findOne(
        and(eq(planRevisions.plan_id, planId), eq(planRevisions.revision, version)),
      );
    },
    history(planId: string) {
      return revisions.list(eq(planRevisions.plan_id, planId), desc(planRevisions.revision));
    },
    steps,
    edges,
    attempts,
    handoffs,
    latestHandoff: (stepId: string) =>
      handoffs.list(eq(planHandoffs.step_id, stepId), desc(planHandoffs.version)).at(0),
    attemptsOf: (stepId: string) =>
      attempts.list(eq(planStepAttempts.plan_step_id, stepId), asc(planStepAttempts.attempt_no)),
    attemptForRun: (runId: string) => attempts.findOne(eq(planStepAttempts.run_id, runId)),
    stepsAt: (revisionId: string) =>
      steps.list(eq(planSteps.revision_id, revisionId), asc(planSteps.position)),
    edgesAt: (revisionId: string) =>
      edges.list(eq(planEdges.revision_id, revisionId), asc(planEdges.position)),
    stepForCard: (cardId: string) => steps.findOne(eq(planSteps.card_id, cardId)),
  };
}

export function knowledgeRepository(db: Db) {
  const base = crud(db, projectKnowledge);
  return {
    ...base,
    history(projectId: string) {
      return base.list(eq(projectKnowledge.project_id, projectId), desc(projectKnowledge.version));
    },
    latest(projectId: string, entryId: string) {
      return base
        .list(
          and(eq(projectKnowledge.project_id, projectId), eq(projectKnowledge.entry_id, entryId)),
          desc(projectKnowledge.version),
        )
        .at(0);
    },
  };
}

export function planningOperationRepository(db: Db) {
  const base = crud(db, planningOperations);
  return {
    ...base,
    find(projectId: string, actor: string, operationId: string) {
      return base.findOne(
        and(
          eq(planningOperations.project_id, projectId),
          eq(planningOperations.actor, actor),
          eq(planningOperations.operation_id, operationId),
        ),
      );
    },
  };
}

export function runKnowledgeRepository(db: Db) {
  const base = crud(db, runKnowledge);
  return { ...base, byRun: (id: string) => base.findOne(eq(runKnowledge.run_id, id)) };
}
