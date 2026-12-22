import { defineRoute } from '../app/route.ts';
import { lazyRouteComponent } from '@tanstack/react-router';

export default defineRoute({
  path: '/demo',
  component: lazyRouteComponent(() => import('../demo/Scene.tsx'), 'Scene'),
});
