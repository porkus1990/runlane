import type { PageRoute } from './route.ts';

export const pages: PageRoute[] = Object.values(
  import.meta.glob<PageRoute>(['../routes/*.tsx', '!../routes/*.test.tsx'], {
    eager: true,
    import: 'default',
  }),
);

export const navEntries = pages
  .flatMap((page) => (page.nav ? [{ path: page.path, ...page.nav }] : []))
  .sort((a, b) => a.order - b.order);

export const navigation = (owner: boolean) =>
  navEntries
    .filter((entry) => owner || !entry.ownerOnly)
    .map((entry) => ({ ...entry, path: entry.path.split('/{')[0]! }));
