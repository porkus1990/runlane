/**
 * Writing to a live stream whose client may hang. `write()` never blocks; what the client does not
 * take piles up in memory, so a connection with too much pending output is closed.
 */
export const MAX_PENDING_BYTES = 1024 * 1024;

export interface SseTarget {
  writableEnded: boolean;
  writableLength: number;
  write(chunk: string): boolean;
  destroy(): void;
}

export function sseWrite(response: SseTarget, chunk: string, limit = MAX_PENDING_BYTES): void {
  if (response.writableEnded) return;
  if (!response.write(chunk) && response.writableLength > limit) response.destroy();
}
