/**
 * Bridge between a plugin's UI and Runlane (PLAN 9.1, point 5). The UI runs in an iframe with
 * `sandbox="allow-scripts"` (opaque origin: no cookies, no access to the page) and a CSP without
 * network access; `postMessage` is its only way out. This file has no imports: the web app and the
 * server both use it.
 */
export const BRIDGE_VERSION = 1;

/** Messages of the frame. */
export type FrameMessage =
  | { runlane: 1; type: 'ready' }
  | { runlane: 1; type: 'resize'; height: number }
  | { runlane: 1; type: 'request'; id: number; method: string; params: unknown };

/** Messages of the host. */
export type HostMessage =
  | { runlane: 1; type: 'init'; context: unknown }
  | { runlane: 1; type: 'response'; id: number; ok: true; result: unknown }
  | { runlane: 1; type: 'response'; id: number; ok: false; error: string };

/** What a UI entry script finds as `window.runlane` (and, deprecated, `window.werkbank`). */
export interface RunlaneBridge {
  /** Resolves with the slot context (slot, plugin, project or card). */
  ready: Promise<unknown>;
  request(method: string, params?: unknown): Promise<unknown>;
  resize(height?: number): void;
}

/** Plain script injected before the entry script of the plugin. */
export const BRIDGE_SCRIPT = `(() => {
  const pending = new Map();
  let next = 0;
  let init;
  const ready = new Promise((resolve) => (init = resolve));
  const post = (message) => parent.postMessage({ runlane: ${BRIDGE_VERSION}, ...message }, '*');
  addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== parent || !data || (data.runlane ?? data.werkbank) !== ${BRIDGE_VERSION}) return;
    if (data.type === 'init') return init(data.context);
    const call = data.type === 'response' && pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if (data.ok) call.resolve(data.result);
    else call.reject(new Error(data.error));
  });
  window.runlane = Object.freeze({
    ready,
    request: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject });
        post({ type: 'request', id, method, params });
      }),
    resize: (height) =>
      post({ type: 'resize', height: height ?? document.documentElement.scrollHeight }),
  });
  // Deprecated alias of the Werkbank era (HR-2).
  window.werkbank = window.runlane;
  post({ type: 'ready' });
})();`;

/** Keeps a script from ending its own `<script>` element. */
const inline = (code: string) => code.replace(/<\/(script)/gi, '<\\/$1');

/** Complete document of a UI slot. The entry script must be self-contained (no imports). */
export function frameDocument(entryScript: string): string {
  const csp =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'";
  return [
    '<!doctype html><html lang="de"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${csp}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // Frames cannot load the workspace font or stylesheet under the sandbox policy.
    `<style>
      :root { color-scheme: light; color: #21201e; background: white; }
      body { margin: 0; font: 14px/1.48 Inter, Arial, sans-serif; letter-spacing: -.016em; overflow-wrap: anywhere; }
      :where(button, input, textarea, select) { font: inherit; max-width: 100%; box-sizing: border-box; }
      :where(button, select, textarea, input:not([type="checkbox"],[type="radio"],[type="range"],[type="color"],[type="file"])) {
        min-height: 37px; border: 1px solid #dedbd4; border-radius: 8px; padding: 8px 12px; background: #faf9f7;
      }
      :where(button) { font-size: 13px; font-weight: 570; background: white; cursor: pointer; }
      :where(button[type="submit"], input[type="submit"]) { background: #ffb443; border-color: #f0a332; color: #2e210d; }
      :where(a) { color: #9a5b08; }
      :where(:focus-visible) { outline: 2px solid #e59624; outline-offset: 2px; }
    </style>`,
    `</head><body><div id="app"></div><script>${inline(BRIDGE_SCRIPT)}</script>`,
    `<script type="module">${inline(entryScript)}</script></body></html>`,
  ].join('');
}

/** Deprecated name of `RunlaneBridge`. */
export type WerkbankBridge = RunlaneBridge;
