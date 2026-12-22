import { lazyRouteComponent } from '@tanstack/react-router';
import { defineRoute } from '../app/route.ts';

export default defineRoute({
  path: '/plugins/$id',
  component: lazyRouteComponent(() => import('../pages/PluginPage.tsx')),
});
