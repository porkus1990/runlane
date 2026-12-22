import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/setup',
  component: lazyRouteComponent(() => import('../pages/Setup.tsx')),
  public: true,
});
