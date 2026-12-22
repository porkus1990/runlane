import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/welcome/{-$step}',
  nav: { labelKey: 'onboarding:title', order: 85, ownerOnly: true },
  component: lazyRouteComponent(() => import('../pages/Welcome.tsx')),
});
