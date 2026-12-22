import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/system',
  nav: { labelKey: 'system:title', order: 80, ownerOnly: true },
  component: lazyRouteComponent(() => import('../pages/System.tsx')),
});
