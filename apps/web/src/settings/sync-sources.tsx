import { useQuery } from '@tanstack/react-query';
import { defineSection } from '../app/section.ts';
import { Sources } from '../components/sync/Sources.tsx';
import { meQuery } from '../lib/auth.ts';

/** Only rendered for the owner; the server refuses the routes for everybody else anyway. */
function SyncSources() {
  const owner = useQuery(meQuery).data?.role === 'owner';
  return owner ? <Sources /> : null;
}

export default defineSection({
  titleKey: 'sync:sources.title',
  order: 65,
  ownerOnly: true,
  component: SyncSources,
});
