import { useQuery } from '@tanstack/react-query';
import { hintOverviewQuery, type ProjectLink } from './api.ts';
import { syncCounts } from './view.ts';

/** Numbers of the badges; the overview is for leads and the owner only, others count from the links. */
export function useSyncCounts(
  project: string,
  links: ProjectLink[] | undefined,
  canManage: boolean,
) {
  const overview = useQuery({
    ...hintOverviewQuery(project),
    enabled: canManage && !!links?.length,
  });
  return { ...syncCounts(links, overview.data?.cards), cards: overview.data?.cards ?? [] };
}
