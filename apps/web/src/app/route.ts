import type { RouteComponent } from '@tanstack/react-router';

/**
 * A page. Each file in `src/routes/` default-exports one; the router and the navigation pick it up
 * automatically.
 */
export interface PageRoute {
  /** TanStack Router path, e.g. `/projects/$slug`. */
  path: string;
  component: RouteComponent;
  /** Shown without login and without the app layout. */
  public?: boolean;
  /** Uses the full width and height of the window (the board). */
  wide?: boolean;
  /** Entry in the main navigation; `labelKey` is `<area>:<key>`. */
  nav?: { labelKey: string; order: number; ownerOnly?: boolean };
}

declare module '@tanstack/react-router' {
  interface HistoryState {
    fromWorkspace?: string;
    boardOverlay?: boolean;
  }
  interface StaticDataRouteOption {
    wide?: boolean;
  }
}

export const defineRoute = (route: PageRoute): PageRoute => route;
