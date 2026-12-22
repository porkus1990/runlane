import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/tasks/$slug/$ref',
  component: lazyRouteComponent(() => import('../pages/TaskPage.tsx')),
});
