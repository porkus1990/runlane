import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/system',
  component: lazyRouteComponent(() => import('../pages/System.tsx')),
});
