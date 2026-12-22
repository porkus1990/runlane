import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/integrations',
  component: lazyRouteComponent(() => import('../pages/Integrations.tsx')),
  nav: { labelKey: 'workspace:integrations', order: 16 },
});
