import {
  createRootRoute,
  createRoute,
  createRouter,
  isRedirect,
  Link,
  Outlet,
  redirect,
  type ErrorComponentProps,
} from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { AuthScreen } from '../components/AuthScreen.tsx';
import { Button } from '../components/Button.tsx';
import { ApiRequestError, errorText } from '../lib/api.ts';
import { meQuery } from '../lib/auth.ts';
import { queryClient } from '../lib/query.ts';
import { rememberTarget } from '../lib/return-to.ts';
import { projectsQuery } from '../board/api.ts';
import { overviewQuery } from '../board/workspace.ts';
import { openApprovalsQuery } from '../approvals/api.ts';
import { active } from '../components/home/Overview.tsx';
import { Layout } from './Layout.tsx';
import { isPractice } from '../lib/practice.ts';
import { pages } from './pages.ts';

function NotFound() {
  const { t } = useTranslation();
  return (
    <AuthScreen title={t('notFound.title')}>
      <Link to="/" className="text-accent underline">
        {t('notFound.back')}
      </Link>
    </AuthScreen>
  );
}

function Failure({ error }: ErrorComponentProps) {
  const { t } = useTranslation();
  return (
    <AuthScreen title={t('failure.title')}>
      <p role="alert">{errorText(t, error)}</p>
      <Button onClick={() => location.reload()}>{t('failure.retry')}</Button>
    </AuthScreen>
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
      const user = await queryClient.ensureQueryData(meQuery);
      // The server blocks everything else until the password is changed.
      if (user.must_change_password) throw redirect({ to: '/password-change' });
      if (location.pathname === '/' || location.pathname === '/inbox') {
        // Start independent reads together after authentication. Mounted components
        // share these requests and the existing live invalidation rules.
        void queryClient.prefetchQuery(projectsQuery);
        void queryClient.prefetchQuery(overviewQuery);
        void queryClient.prefetchQuery(openApprovalsQuery);
        void queryClient.prefetchQuery(active);
      }
    } catch (error) {
      if (isRedirect(error)) throw error;
      if (error instanceof ApiRequestError && error.status === 401) {
        // E.g. a tapped notification: come back here after signing in.
        rememberTarget(location.href);
        throw redirect({ to: '/login' });
      }
      throw error;
    }
  },
});

// The local workspace has no authentication or administrative pages. It never
// mounts provider callbacks, a real terminal, or a connection form.
const practiceRoutes = new Set([
  '/',
  '/inbox',
  '/board',
  '/integrations',
  '/agents',
  '/tasks/$slug/$ref',
]);
const publicPages = isPractice ? [] : pages.filter((page) => page.public);
const privatePages = pages.filter(
  (page) => !page.public && (!isPractice || practiceRoutes.has(page.path)),
);

const routeTree = rootRoute.addChildren([
  ...publicPages.map((page) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path: page.path,
      component: page.component,
    }),
  ),
  appRoute.addChildren([
    ...(isPractice
      ? [
          createRoute({
            getParentRoute: () => appRoute,
            path: '/projects/$slug/{-$card}',
            beforeLoad: ({ params }) => {
              throw redirect({ to: '/board', search: { project: params.slug }, replace: true });
            },
          }),
          createRoute({
            getParentRoute: () => appRoute,
            path: '/runs/$id',
            beforeLoad: async ({ params }) => {
              const { request } = await import('../demo/workspace.ts');
              const task = request('/runs/' + encodeURIComponent(params.id) + '/task', 'GET');
              if (typeof task === 'string') throw redirect({ to: task, replace: true });
              throw redirect({ to: '/agents', replace: true });
            },
          }),
        ]
      : []),
    ...privatePages.map((page) =>
      createRoute({
        getParentRoute: () => appRoute,
        path: page.path,
        component: page.component,
        staticData: { wide: page.wide ?? false },
      }),
    ),
  ]),
]);

export const router = createRouter({
  routeTree,
  basepath: isPractice ? '/practice' : '/',
  defaultErrorComponent: Failure,
});
