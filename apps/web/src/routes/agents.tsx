import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/agents',
  component: lazyRouteComponent(() => import('../pages/Agents.tsx')),
  nav: { ownerOnly: true, labelKey: 'home:desk.agents', order: 15 },
});
