import type { PlanDraft } from '@werkbank/shared';
import { AppError } from '../errors.ts';

export function orderSteps(draft: PlanDraft) {
  const steps = new Map(draft.steps.map((step) => [step.key, step]));
  const invalid = () =>
    new AppError(400, 'planning.invalid_graph', 'Schritt oder Abhängigkeit ist ungültig.');
  if (steps.size !== draft.steps.length) throw invalid();
  for (const requirement of draft.requirements) {
    if (
      new Set(requirement.steps).size !== requirement.steps.length ||
      requirement.steps.some((step) => !steps.has(step))
    )
      throw invalid();
  }

  const predecessors = new Map(draft.steps.map((step) => [step.key, new Set<string>()]));
  const successors = new Map(draft.steps.map((step) => [step.key, new Set<string>()]));
  for (const { predecessor, successor } of draft.edges) {
    const incoming = predecessors.get(successor);
    const outgoing = successors.get(predecessor);
    if (!incoming || !outgoing || predecessor === successor || incoming.has(predecessor))
      throw invalid();
    incoming.add(predecessor);
    outgoing.add(successor);
  }

  const work = new Map(Array.from(predecessors, ([key, incoming]) => [key, incoming.size]));
  const queue = draft.steps.filter((step) => work.get(step.key) === 0);
  for (const step of queue) {
    for (const successor of successors.get(step.key)!) {
      const remaining = work.get(successor)! - 1;
      work.set(successor, remaining);
      if (remaining === 0) queue.push(steps.get(successor)!);
    }
  }
  if (queue.length !== steps.size) throw invalid();

  const completion = new Map<string, number>();
  let total = 0;
  for (const step of queue) {
    const minutes = step.estimate.minutes;
    completion.set(
      step.key,
      minutes +
        Math.max(0, ...Array.from(predecessors.get(step.key)!, (key) => completion.get(key)!)),
    );
    total += minutes;
  }
  const critical = Math.max(0, ...completion.values());
  return {
    ordered: queue,
    predecessors,
    critical,
    total,
    parallelLowerBound: draft.parallelism
      ? Math.max(critical, Math.ceil(total / draft.parallelism))
      : null,
  };
}
