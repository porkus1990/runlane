import {
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  redirect,
  type ErrorComponentProps,
} from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { Button } from '../components/Button.tsx';
import { ApiRequestError, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { queryClient } from '../lib/query.ts';
import { rememberTarget } from '../lib/return-to.ts';
import { Layout } from './Layout.tsx';
import { pages } from './pages.ts';

function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold">{t('notFound.title')}</h1>
      <Link to="/" className="text-accent underline">
        {t('notFound.back')}
      </Link>
    </div>
  );
}

function Failure({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="flex flex-col items-start gap-3 p-6">
      <h1 className="text-xl font-semibold">{t('failure.title')}</h1>
      <p>{errorText(t, error)}</p>
      <Button onClick={() => location.reload()}>{t('failure.retry')}</Button>
    </div>
  );
}

const rootRoute = createRootRoute({ component: Outlet, notFoundComponent: NotFound });

/** Parent of every page that needs a login. */
const appRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: 'app',
  component: Layout,
  beforeLoad: async ({ location }) => {
    try {
      await queryClient.ensureQueryData(meQuery);
    } catch (error) {
      if (error instanceof ApiRequestError && error.status === 401) {
        // E.g. a tapped notification: come back here after signing in.
        rememberTarget(location.href);
        throw redirect({ to: '/login' });
      }
      throw error;
    }
  },
});

const publicPages = pages.filter((page) => page.public);
const privatePages = pages.filter((page) => !page.public);

const routeTree = rootRoute.addChildren([
  ...publicPages.map((page) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: page.path,
      component: page.component,
    }),
  ),
  appRoute.addChildren(
    privatePages.map((page) =>
      createRoute({
        getParentRoute: () => appRoute,
        path: page.path,
        component: page.component,
        staticData: { wide: page.wide ?? false },
      }),
    ),
  ),
]);

export const router = createRouter({ routeTree, defaultErrorComponent: Failure });
