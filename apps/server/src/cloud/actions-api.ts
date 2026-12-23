/**
 * The few GitHub REST calls of the cloud executor (AP 5.4). The address is fixed like in
 * `@runlane/providers` (D-53). Sources (read 12.12.2026, API description of
 * github/rest-api-description and):
 * https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event
 * https://docs.github.com/en/rest/actions/workflow-runs
 * https://docs.github.com/en/rest/actions/workflow-jobs
 * https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch
 * https://docs.github.com/en/rest/branches/branches#get-a-branch
 * https://docs.github.com/en/rest/commits/commits#compare-two-commits
 */
import { ProviderError, type ProviderErrorCode, type RepoRef } from '@runlane/providers';

const API = 'https://api.github.com';
const API_VERSION = '2022-11-28';

export const WORKFLOW_FILE = 'runlane.yml';
/** File name of the Werkbank era; repositories that installed it keep working (HR-2). */
export const LEGACY_WORKFLOW_FILE = 'werkbank.yml';

export interface WorkflowRun {
  status: string | null;
  conclusion: string | null;
  html_url: string;
}

export interface WorkflowJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: { name: string; status: string; conclusion: string | null; number: number }[];
}

export type Protection = 'protected' | 'unprotected' | 'unknown';

const segment = (value: string) => {
  if (!/^[A-Za-z0-9_.-]+$/.test(value) || value === '.' || value === '..') {
    throw new ProviderError('rejected', 'Ungültiger Repository-Name.');
  }
  return value;
};
const ref = (branch: string) => branch.split('/').map(encodeURIComponent).join('/');

export function actionsApi(token: string, fetcher: typeof fetch) {
  async function send(method: string, path: string, body?: unknown): Promise<Response> {
    let response: Response;
    try {
      response = await fetcher(`${API}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'runlane',
          'X-GitHub-Api-Version': API_VERSION,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new ProviderError('network', 'GitHub ist nicht erreichbar.');
    }
    if (response.ok) return response;
    const { status } = response;
    const limited =
      status === 429 ||
      (status === 403 &&
        (response.headers.get('x-ratelimit-remaining') === '0' ||
          response.headers.has('retry-after')));
    const codes: Record<number, ProviderErrorCode> = {
      401: 'unauthorized',
      403: 'forbidden',
      404: 'not_found',
    };
    const code = limited ? 'rate_limited' : (codes[status] ?? 'rejected');
    const detail = await response
      .json()
      .then((data) => String((data as { message?: string }).message ?? ''))
      .catch(() => '');
    throw new ProviderError(
      code,
      `GitHub antwortet mit ${status}: ${detail.slice(0, 300)}`,
      status,
    );
  }

  const base = (repo: RepoRef) => `/repos/${segment(repo.owner)}/${segment(repo.name)}`;
  const json = async <T>(method: string, path: string, body?: unknown) =>
    (await send(method, path, body)).json() as Promise<T>;

  return {
    /** The workflow file the repository has: the new name first, then the old one. */
    async findWorkflow(repo: RepoRef): Promise<string | null> {
      for (const file of [WORKFLOW_FILE, LEGACY_WORKFLOW_FILE]) {
        try {
          await send('GET', `${base(repo)}/actions/workflows/${file}`);
          return file;
        } catch (error) {
          if (!(error instanceof ProviderError && error.code === 'not_found')) throw error;
        }
      }
      return null;
    },

    async hasWorkflow(repo: RepoRef): Promise<boolean> {
      return (await this.findWorkflow(repo)) !== null;
    },

    /** `return_run_details` gives the id of the new run at once. */
    dispatch(
      repo: RepoRef,
      branch: string,
      inputs: Record<string, string>,
      file: string = WORKFLOW_FILE,
    ) {
      return json<{ workflow_run_id: number; html_url: string }>(
        'POST',
        `${base(repo)}/actions/workflows/${file}/dispatches`,
        { ref: branch, inputs, return_run_details: true },
      );
    },

    getRun: (repo: RepoRef, id: number) =>
      json<WorkflowRun>('GET', `${base(repo)}/actions/runs/${id}`),

    async listJobs(repo: RepoRef, id: number): Promise<WorkflowJob[]> {
      const path = `${base(repo)}/actions/runs/${id}/jobs?per_page=30`;
      return (await json<{ jobs: WorkflowJob[] }>('GET', path)).jobs;
    },

    /** Plain text; GitHub redirects to a short-lived address (without our token). */
    async jobLog(repo: RepoRef, jobId: number): Promise<string> {
      return (await send('GET', `${base(repo)}/actions/jobs/${jobId}/logs`)).text();
    },

    async cancel(repo: RepoRef, id: number): Promise<void> {
      try {
        await send('POST', `${base(repo)}/actions/runs/${id}/cancel`);
      } catch (error) {
        // 409: already finished.
        if (!(error instanceof ProviderError && error.status === 409)) throw error;
      }
    },

    /** Branch protection or a ruleset that keeps direct pushes out. */
    async protection(repo: RepoRef, branch: string): Promise<Protection> {
      let known = false;
      try {
        const rules = await json<{ type: string }[]>(
          'GET',
          `${base(repo)}/rules/branches/${ref(branch)}`,
        );
        if (rules.some((r) => r.type === 'pull_request' || r.type === 'update')) return 'protected';
        known = true;
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
      }
      try {
        const info = await json<{ protected?: boolean }>(
          'GET',
          `${base(repo)}/branches/${ref(branch)}`,
        );
        if (info.protected) return 'protected';
        known = true;
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
      }
      return known ? 'unprotected' : 'unknown';
    },

    /** `null` if the branch does not exist. */
    async compare(repo: RepoRef, from: string, to: string) {
      try {
        return await json<{ ahead_by: number; files?: { filename: string }[] }>(
          'GET',
          `${base(repo)}/compare/${ref(from)}...${ref(to)}`,
        );
      } catch (error) {
        if (error instanceof ProviderError && error.code === 'not_found') return null;
        throw error;
      }
    },
  };
}

export type ActionsApi = ReturnType<typeof actionsApi>;
