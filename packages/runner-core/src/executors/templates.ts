/** The built-in CLI templates plus the user's own ones in `<data>/executors/*.json`. */
import { join } from 'node:path';
import type { Executor } from '../executor.ts';
import codexCli from './codex-cli.json' with { type: 'json' };
import geminiCli from './gemini-cli.json' with { type: 'json' };
import opencode from './opencode.json' with { type: 'json' };
import { createTemplateExecutor } from './template-executor.ts';
import { loadTemplates, templateSchema, type CliTemplate } from './template.ts';

export function builtinTemplates(): CliTemplate[] {
  return [geminiCli, codexCli, opencode].map((template) => templateSchema.parse(template));
}

export interface TemplateSources {
  dataDir?: string;
  /** Ids of executors written in code; a template cannot replace them. */
  reserved?: string[];
  warn?: (message: string) => void;
}

/** A user template with the id of a built-in template replaces it. */
export function createTemplateExecutors({
  dataDir,
  reserved = [],
  warn = (message) => void process.stderr.write(`${message}\n`),
}: TemplateSources = {}): Executor[] {
  const own = dataDir ? loadTemplates(join(dataDir, 'executors'), warn) : [];
  const byId = new Map<string, CliTemplate>();
  for (const template of [...builtinTemplates(), ...own]) {
    if (reserved.includes(template.id)) {
      warn(`Executor-Vorlage „${template.id}“ übersprungen: Die Kennung ist vergeben.`);
    } else byId.set(template.id, template);
  }
  return [...byId.values()].map((template) => createTemplateExecutor(template));
}
