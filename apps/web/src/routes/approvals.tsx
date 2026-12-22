import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/approvals/{-$id}',
  component: lazyRouteComponent(() => import('../pages/Approvals.tsx')),
  nav: { labelKey: 'approvals:nav', order: 20 },
});
