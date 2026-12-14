/** Result of a connection check; stored in `connections.config.last_check`. */
export interface MissingPermission {
  permission:
    | 'metadata'
    | 'contents'
    | 'pull_requests'
    | 'issues'
    | 'administration'
    // Gitea scope categories and GitLab's scope.
    | 'user'
    | 'repository'
    | 'issue'
    | 'api';
  needed: 'read' | 'write';
  granted: 'none' | 'read';
}

export type CheckCode =
  | 'ok'
  | 'missing_permissions'
  | 'invalid_token'
  | 'forbidden'
  | 'repository_not_found'
  | 'no_repository'
  | 'rate_limited'
  | 'unreachable'
  | 'unexpected';

export interface CheckResult {
  code: CheckCode;
  /** Granted rights such as `contents:write`. */
  scopes: string[];
  missing: MissingPermission[];
  /** Repository the permissions were probed on. */
  repository?: string;
  /** HTTP status behind `unexpected`. */
  status?: number;
  warnings?: ('classic_token' | 'public_repository')[];
}

export const result = (code: CheckCode, extra: Partial<CheckResult> = {}): CheckResult => ({
  code,
  scopes: [],
  missing: [],
  ...extra,
});
