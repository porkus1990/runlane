import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/import',
  component: lazyRouteComponent(() => import('../pages/ImportPage.tsx')),
  nav: { ownerOnly: true, labelKey: 'import:nav', order: 20 },
});
