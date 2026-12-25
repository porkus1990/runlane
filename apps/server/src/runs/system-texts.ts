/** What a runner may say about texts it wrote itself: known codes only, everything else is text. */
import { parseSystemText, type RunEventData, type RunResult } from '@runlane/shared';

/** Codes a runner may put on a log line or a waiting reason. */
const logCode = (code: string) => code.startsWith('log.');
const resultCode = (code: string) => /^(log|point|result)\./.test(code);

/** Drops a code or parameters that do not check out; the words of the runner stay. */
export function checkedEvent(event: RunEventData): RunEventData {
  if ((event.type !== 'log' && event.type !== 'status') || event.payload.code === undefined)
    return event;
  const { code, params, ...payload } = event.payload;
  const text = logCode(code) ? parseSystemText({ code, params }) : null;
  return {
    ...event,
    payload: text
      ? { ...payload, code: text.code, ...(text.params && { params: text.params }) }
      : payload,
  } as RunEventData;
}

export function checkedResult<T extends RunResult | null>(result: T): T {
  if (!result?.system_texts) return result;
  const system_texts = result.system_texts.flatMap(({ message, code, params }) => {
    const text = resultCode(code) ? parseSystemText({ code, params }) : null;
    return text ? [{ message, code: text.code, ...(text.params && { params: text.params }) }] : [];
  });
  return { ...result, system_texts };
}
