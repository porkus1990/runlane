/**
 * What the owner can do with a run in the web terminal (AP 5.2), and the three protocol messages for
 * it. Local shim like the others in `protocol.ts`; belongs into `packages/shared`.
 *
 * There is deliberately no raw keyboard: typed into Claude Code, `!` opens a shell that no hook or
 * permission rule sees, and Shift+Tab changes the permission mode. Input is one checked text or one
 * of a few keys.
 */
import { z } from 'zod';
import { idSchema } from '@werkbank/shared';

export const TERMINAL_KEYS = {
  up: '\x1b[A',
  down: '\x1b[B',
  enter: '\r',
  escape: '\x1b',
} as const;
export type TerminalKey = keyof typeof TERMINAL_KEYS;

export const MAX_INPUT_CHARS = 20_000;

export const terminalControlSchema = z.discriminatedUnion('type', [
  /** The run stays open after a turn and takes input. */
  z.object({ type: z.literal('takeover') }),
  z.object({ type: z.literal('release') }),
  z.object({
    type: z.literal('resize'),
    cols: z.number().int().min(20).max(500),
    rows: z.number().int().min(5).max(200),
  }),
  z.object({ type: z.literal('text'), text: z.string().min(1).max(MAX_INPUT_CHARS) }),
  z.object({
    type: z.literal('key'),
    key: z.enum(Object.keys(TERMINAL_KEYS) as [TerminalKey, ...TerminalKey[]]),
  }),
]);
export type TerminalControl = z.infer<typeof terminalControlSchema>;

export const terminalOutputMessageSchema = z.object({
  type: z.literal('terminal_output'),
  run_id: idSchema,
  data: z.string().max(1024 * 1024),
});
/** Sent when the terminal opens and whenever the takeover changes. */
export const terminalStateMessageSchema = z.object({
  type: z.literal('terminal_state'),
  run_id: idSchema,
  held: z.boolean(),
});
export const terminalControlMessageSchema = z.object({
  type: z.literal('terminal_control'),
  run_id: idSchema,
  control: terminalControlSchema,
});

/** Where an executor sends its terminal. */
export interface TerminalSink {
  output(data: string): void;
  state(held: boolean): void;
}

/**
 * Text that is safe to paste into the interactive CLI: no control characters (an escape sequence
 * would end the paste and become key presses) and no leading character that switches the input into
 * another mode (`!` shell, `/` command, `#` memory, `&` cloud).
 */
export function safeInput(text: string): string {
  const clean = text
    .replace(/\r\n?/g, '\n')
    .replace(/[^\P{C}\n\t]/gu, '')
    .trim();
  return /^[!/#&]/.test(clean) ? `Antwort: ${clean}` : clean;
}
