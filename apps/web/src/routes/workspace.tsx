import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import { defineRoute } from '../app/route.ts';
import { projectsQuery } from '../board/api.ts';
import { workspaceQuery, lane } from '../board/workspace.ts';
import { WorkBadge } from '../components/home/Overview.tsx';
import { ProjectGlyph } from '../components/Glyph.tsx';
import { errorText } from '../lib/api.ts';
function Workspace() {
  const { t } = useTranslation('workspace');
  const navigate = useNavigate();
  const selection = useSearch({ strict: false })['project'];
  const projects = useQuery(projectsQuery);
  const items = useQuery(workspaceQuery);
  const failure = projects.error ?? items.error;
  const byId = new Map(projects.data?.map((p) => [p.id, p]));
  const filter = projects.data?.find((p) => p.slug === selection)?.id ?? '';
  const cards = items.data?.cards.filter(
    (c) => byId.has(c.project_id) && (!filter || c.project_id === filter),
  );
  return (
    <>
      <div className="ws-heading">
        <h1>{t('board')}</h1>
        <select
          className="min-h-11 max-w-full rounded-control border border-border bg-surface px-3 text-sm"
          aria-label={t('home:desk.project')}
          value={filter}
          onChange={(e) => {
            const slug = byId.get(e.target.value)?.slug;
            void navigate({ to: '/board', replace: true, search: slug ? { project: slug } : {} });
          }}
        >
          <option value="">{t('allProjects')}</option>
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      {failure ? (
        <p role="alert">{errorText(t, failure)}</p>
      ) : !cards || projects.isPending ? (
        <p>{t('common:loading')}</p>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {(['open', 'running', 'attention', 'done'] as const).map((name) => {
            const matches = cards.filter((c) => lane(c) === name);
            return (
              <section key={name} className="ws-lane">
                <h2>
                  {t(name)} <span className="ws-count">{matches.length}</span>
                </h2>
                {matches.map((c) => (
                  <Link
                    className="ws-panel ws-tile"
                    key={c.id}
                    state={{ fromWorkspace: true }}
                    to={'/projects/' + byId.get(c.project_id)!.slug + '/' + c.ref}
                  >
                    <div className="flex items-center gap-2 text-xs text-muted">
                      <ProjectGlyph slug={byId.get(c.project_id)!.slug} />
                      {c.ref}
                    </div>
                    <h3>{c.title}</h3>
                    <div>
                      <WorkBadge card={c} />
                    </div>
                  </Link>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </>
  );
}
export default defineRoute({
  path: '/board',
  component: Workspace,
  nav: { labelKey: 'workspace:board', order: 12 },
});
