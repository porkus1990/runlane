import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/welcome/{-$step}',
  component: lazyRouteComponent(() => import('../pages/Welcome.tsx')),
});
