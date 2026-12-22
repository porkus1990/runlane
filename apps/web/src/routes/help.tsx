import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/help/{-$topic}',
  component: lazyRouteComponent(() => import('../pages/Help.tsx')),
  nav: { labelKey: 'help:nav', order: 95 },
});
