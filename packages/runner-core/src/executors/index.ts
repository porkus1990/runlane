/** The executors every runner knows. A new one is added to this list. */
import type { Executor } from '../executor.ts';
import { createClaudeCodeExecutor } from './claude-code.ts';
import { createFakeExecutor } from './fake.ts';
import { createTemplateExecutors } from './templates.ts';

const builtin: (() => Executor)[] = [createClaudeCodeExecutor];

/** `fake: true` adds the scripted test executor; it is never offered otherwise. */
export function createExecutors(options: { fake?: boolean; dataDir?: string } = {}): Executor[] {
  const executors = builtin.map((create) => create());
  if (options.fake) executors.push(createFakeExecutor());
  // CLI templates (PLAN 6.4), including the user's own ones.
  const reserved = [
    ...executors.map((e) => e.id),
    'claude-code',
    'agent-sdk',
    'cloud-github',
    'fake',
  ];
  executors.push(...createTemplateExecutors({ dataDir: options.dataDir, reserved }));
  return executors;
}
