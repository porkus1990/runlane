import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { expect, test } from 'vitest';
import { boardQuery } from '../board/api.ts';
import type { BoardData } from '../board/types.ts';
import { NO_PERMISSIONS, resolvePermissions, useProjectPermissions } from './permissions.ts';

const lead = { edit: true, manage: true, review: true, admin: false };

test('missing, malformed or non-boolean permissions grant nothing', () => {
  for (const raw of [undefined, null, 'yes', 1, {}, { edit: 'true', manage: 1, review: {} }]) {
    expect(resolvePermissions(raw)).toEqual(NO_PERMISSIONS);
  }
});

test('role combinations map one to one and unknown keys are ignored', () => {
  expect(resolvePermissions(lead)).toEqual(lead);
  const viewer = { edit: false, manage: false, review: false, admin: false };
  expect(resolvePermissions(viewer)).toEqual(viewer);
  const reviewer = { ...viewer, review: true };
  expect(resolvePermissions({ ...reviewer, extra: true })).toEqual(reviewer);
  const developer = { ...viewer, edit: true };
  expect(resolvePermissions(developer)).toEqual(developer);
});

function probe(seed: unknown) {
  const client = new QueryClient();
  if (seed !== undefined) client.setQueryData(boardQuery('demo').queryKey, seed as BoardData);
  let seen: ReturnType<typeof useProjectPermissions> | undefined;
  function Probe() {
    seen = useProjectPermissions('demo');
    return null;
  }
  renderToString(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return seen;
}

test('while the board loads nothing is allowed and the hook is not ready', () => {
  expect(probe(undefined)).toEqual({ ...NO_PERMISSIONS, ready: false });
});

test('a board answer without the field is ready but grants nothing', () => {
  expect(probe({ project: {}, columns: [], repos: [], cards: [] })).toEqual({
    ...NO_PERMISSIONS,
    ready: true,
  });
});

test('a board answer with permissions is passed through', () => {
  expect(probe({ permissions: lead, project: {}, columns: [], repos: [], cards: [] })).toEqual({
    ...lead,
    ready: true,
  });
});
