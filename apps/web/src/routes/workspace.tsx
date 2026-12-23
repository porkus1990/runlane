import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/board',
  component: lazyRouteComponent(() => import('../pages/WorkspacePage.tsx')),
  nav: { labelKey: 'workspace:board', order: 12 },
});
