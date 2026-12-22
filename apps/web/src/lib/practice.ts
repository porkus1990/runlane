/** A separate document and query cache. Reloading discards this session. */
export const isPractice =
  typeof window !== 'undefined' && /^\/practice(?:\/|$)/.test(window.location.pathname);
