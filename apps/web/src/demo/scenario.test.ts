import { describe, expect, it } from 'vitest';
import { initialDemo, transition } from './scenario.ts';

const run = (events: Parameters<typeof transition>[1][]) =>
  events.reduce(transition, initialDemo());
describe('demo scenario', () => {
  it('follows both answer paths through merge', () => {
    for (const unit of ['m', 'ft'] as const) {
      const state = run([
        { type: 'START' },
        { type: 'ASK' },
        { type: 'ANSWER', unit },
        { type: 'FINISH' },
        { type: 'MERGE' },
      ]);
      expect(state.status).toBe('done');
      expect(state.unit).toBe(unit);
      expect(state.pullRequest).toBe(42);
    }
  });
  it('ignores invalid and duplicate events', () => {
    const state = initialDemo();
    expect(transition(state, { type: 'ASK' })).toBe(state);
    const started = transition(state, { type: 'START' });
    expect(transition(started, { type: 'START' })).toBe(started);
  });
  it('resets every state and does not mutate the fixture', () => {
    let state = initialDemo();
    for (const event of [
      { type: 'START' },
      { type: 'ASK' },
      { type: 'ANSWER', unit: 'm' as const },
      { type: 'FINISH' },
      { type: 'MERGE' },
    ] as const) {
      state = transition(state, event);
      expect(transition(state, { type: 'RESET' })).toEqual(initialDemo());
    }
    expect(initialDemo().card.column).toBe('ideas');
  });
});
