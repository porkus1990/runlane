import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/login',
  component: lazyRouteComponent(() => import('../pages/Login.tsx')),
  public: true,
});
