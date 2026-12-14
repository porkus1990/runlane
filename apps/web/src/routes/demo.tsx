import { defineRoute } from '../app/route.ts';
import { Scene } from '../demo/Scene.tsx';

export default defineRoute({
  path: '/demo',
  component: Scene,
});
