/** Where to go after signing in. Only paths of this app are accepted. */
const KEY = 'werkbank.return-to';

const local = (path: string) => /^\/(?![/\\])/.test(path);

export function rememberTarget(path: string): void {
  if (local(path) && path !== '/') sessionStorage.setItem(KEY, path);
}

export function takeTarget(): string {
  const path = sessionStorage.getItem(KEY);
  sessionStorage.removeItem(KEY);
  return path && local(path) ? path : '/';
}
