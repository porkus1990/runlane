import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/projects/$slug/{-$card}',
  component: lazyRouteComponent(() => import('../pages/BoardPage.tsx')),
  wide: true,
});
