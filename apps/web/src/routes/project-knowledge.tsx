import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/projects/$slug/knowledge',
  component: lazyRouteComponent(() => import('../pages/ProjectKnowledgePage.tsx')),
});
