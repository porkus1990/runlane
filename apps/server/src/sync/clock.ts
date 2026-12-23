/** Clock of an app's sync engine; tests of the old issue service move it (`service.now`). Default: the system clock. */
const clocks = new WeakMap<object, () => number>();

export const setSyncClock = (ctx: object, clock: () => number): void => void clocks.set(ctx, clock);

export const syncNow = (ctx: object): Date => new Date(clocks.get(ctx)?.() ?? Date.now());
