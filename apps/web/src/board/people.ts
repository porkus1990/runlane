/** The people a card of a project can be given to: ids and names. */
import { queryOptions } from '@tanstack/react-query';
import { api } from '../lib/api.ts';

export interface Person {
  id: string;
  name: string;
}

// Under `projects`, so that it is read again with the other project data.
export const peopleQuery = (project: string) =>
  queryOptions({
    queryKey: ['projects', 'people', project],
    staleTime: 60_000,
    queryFn: ({ signal }) => api<{ people: Person[] }>(`/projects/${project}/people`, { signal }),
  });

/** The user id of an assignee that is a person; `null` for nobody, agents and removed accounts. */
export const assignedUser = (assignee: string | null): string | null =>
  assignee?.startsWith('user:') && assignee !== 'user:deleted' ? assignee.slice(5) : null;
