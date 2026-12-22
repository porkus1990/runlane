import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/projects/$slug/planning',
  component: lazyRouteComponent(() => import('../pages/PlanningPage.tsx')),
});
