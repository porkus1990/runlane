/** The complete, local-only data used by the public demo. */
export const RADATLAS = {
  project: { id: 'demo-radatlas', name: 'Radatlas', slug: 'radatlas' },
  card: {
    id: 'demo-rad-7',
    ref: 'RAD-7',
    column: 'ideas',
  },
  run: { id: 'demo-run-1', status: 'ready' },
} as const;

export type DemoStatus = 'ready' | 'running' | 'waiting' | 'resumed' | 'review' | 'done';
export type DemoUnit = 'm' | 'ft';
export type DemoEvent =
  | { type: 'START' }
  | { type: 'ASK' }
  | { type: 'ANSWER'; unit: DemoUnit }
  | { type: 'FINISH' }
  | { type: 'MERGE' }
  | { type: 'RESET' };

export interface DemoState {
  status: DemoStatus;
  unit: DemoUnit | null;
  cardColumn: 'ideas' | 'in_progress' | 'review' | 'done';
  answer: string | null;
  checks: 'pending' | 'passed' | null;
  pullRequest: number | null;
  project: typeof RADATLAS.project;
  card: typeof RADATLAS.card;
}

export function initialDemo(): DemoState {
  return {
    status: 'ready',
    unit: null,
    cardColumn: 'ideas',
    answer: null,
    checks: null,
    pullRequest: null,
    project: { ...RADATLAS.project },
    card: { ...RADATLAS.card },
  };
}

/** A pure reducer: invalid or repeated events leave the state untouched. */
export function transition(state: DemoState, event: DemoEvent): DemoState {
  if (event.type === 'RESET') return initialDemo();
  switch (`${state.status}:${event.type}`) {
    case 'ready:START':
      return { ...state, status: 'running', cardColumn: 'in_progress' };
    case 'running:ASK':
      return { ...state, status: 'waiting' };
    case 'waiting:ANSWER':
      if (event.type !== 'ANSWER') return state;
      return { ...state, status: 'resumed', unit: event.unit, answer: event.unit };
    case 'resumed:FINISH':
      return {
        ...state,
        status: 'review',
        cardColumn: 'review',
        checks: 'passed',
        pullRequest: 42,
      };
    case 'review:MERGE':
      return { ...state, status: 'done', cardColumn: 'done' };
    default:
      return state;
  }
}
