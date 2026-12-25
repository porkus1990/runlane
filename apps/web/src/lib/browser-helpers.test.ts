/** Small browser helpers against stubbed globals: drafts, API errors, push and recovery. */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { api, ApiRequestError, errorText } from './api.ts';
import {
  clearDrafts,
  onDraftReset,
  readDraft,
  removeDraft,
  resetDraft,
  writeDraft,
} from './draft-store.ts';
import { currentSubscription, deviceId, deviceLabel, pushSupported, subscribe } from './push.ts';
import { recoveryFor } from './recovery.ts';
import { hasUnsentChanges, warnBeforeLosingChanges } from './unsaved.ts';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function memoryStorage() {
  const store = Object.create({
    getItem(this: Record<string, string>, key: string) {
      return Object.hasOwn(this, key) ? this[key] : null;
    },
    setItem(this: Record<string, string>, key: string, value: string) {
      this[key] = value;
    },
    removeItem(this: Record<string, string>, key: string) {
      delete this[key];
    },
  }) as Storage;
  return store;
}

describe('drafts', () => {
  const tab = () => {
    const session = memoryStorage();
    vi.stubGlobal('window', { sessionStorage: session, localStorage: memoryStorage() });
    vi.stubGlobal('localStorage', memoryStorage());
    return session;
  };

  test('keeps a changed text and drops one that equals its base', () => {
    const session = tab();
    writeDraft('a', { draft: 'neu', base: 'alt' });
    expect(readDraft('a')).toEqual({ draft: 'neu', base: 'alt' });
    writeDraft('a', { draft: 'alt', base: 'alt' });
    expect(readDraft('a')).toBeNull();
    expect(Object.keys(session)).toEqual([]);
  });

  test.each(['kein json', '"text"', 'null', '{"draft":1,"base":"x"}', '{"draft":"x"}'])(
    'ignores the stored value %s',
    (stored) => {
      tab().setItem('runlane:draft:a', stored);
      expect(readDraft('a')).toBeNull();
    },
  );

  test('blocked storage loses nothing but the persistence', () => {
    vi.stubGlobal('window', {
      get sessionStorage(): Storage {
        throw new Error('blocked');
      },
    });
    expect(() => writeDraft('a', { draft: 'x', base: 'y' })).not.toThrow();
    expect(readDraft('a')).toBeNull();
    expect(() => removeDraft('a')).not.toThrow();
  });

  test('a full storage is tolerated when writing and removing', () => {
    const full = () => {
      throw new Error('quota');
    };
    vi.stubGlobal('window', { sessionStorage: { setItem: full, removeItem: full } });
    expect(() => writeDraft('a', { draft: 'x', base: 'y' })).not.toThrow();
    expect(() => removeDraft('a')).not.toThrow();
  });

  test('a decision elsewhere reaches the mounted fields until they leave', () => {
    tab();
    const seen: string[] = [];
    const first = onDraftReset('a', (text) => seen.push(`1:${text}`));
    const second = onDraftReset('a', (text) => seen.push(`2:${text}`));
    writeDraft('a', { draft: 'x', base: 'y' });
    resetDraft('a', 'server');
    expect(seen).toEqual(['1:server', '2:server']);
    expect(readDraft('a')).toBeNull();
    first();
    second();
    resetDraft('a', 'again');
    resetDraft('unknown', 'nobody');
    expect(seen).toHaveLength(2);
  });

  test('signing out removes drafts and nothing else', () => {
    const session = tab();
    writeDraft('a', { draft: 'x', base: 'y' });
    session.setItem('theme', 'dark');
    clearDrafts();
    expect(Object.keys(session)).toEqual(['theme']);
  });
});

describe('API client', () => {
  const answer = (status: number, body: string | null) =>
    vi.stubGlobal('fetch', async () => new Response(body, { status }));

  test('an empty answer has no value', async () => {
    answer(204, null);
    await expect(api('/x', { method: 'DELETE' })).resolves.toBeUndefined();
  });

  test('a file is sent as it is', async () => {
    let sent: RequestInit | undefined;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent = init;
      return new Response('{}');
    });
    const file = new Blob(['abc']);
    await api('/x', { method: 'POST', body: file });
    expect(sent!.body).toBe(file);
    expect(sent!.headers).toEqual({ 'Content-Type': 'application/octet-stream' });
  });

  test('without network the error has status 0', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('offline');
    });
    await expect(api('/x')).rejects.toMatchObject({ status: 0, code: 'common.network' });
  });

  test('an aborted request stays an abort', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('aborted');
    });
    await expect(api('/x', { signal: AbortSignal.abort() })).rejects.toMatchObject({
      name: 'AbortError',
    });
  });

  test.each([
    [409, '{"error":{"code":"cards.conflict","message":"m","details":{"a":1}}}', 'cards.conflict'],
    [500, '<html>', 'common.unknown'],
    [502, '{"something":"else"}', 'common.unknown'],
    [400, '{"error":{"code":"<script>","message":"m"}}', 'common.unknown'],
  ])('a %i answer %s becomes %s', async (status, body, code) => {
    answer(status, body);
    await expect(api('/x')).rejects.toMatchObject({ status, code });
  });

  test('names the text of an error by area and name', () => {
    const t = ((key: string, options?: { defaultValue: string }) =>
      options?.defaultValue ? `${key}|${options.defaultValue}` : key) as never;
    expect(errorText(t, new Error('x'))).toBe('common:errors.unknown');
    expect(errorText(t, new ApiRequestError(409, 'cards.conflict'))).toBe(
      'cards:errors.conflict|interface:errorWithCode',
    );
  });
});

describe('recovery', () => {
  test.each([
    [401, 'auth.required', 'session', false],
    [403, 'auth.forbidden', 'access', false],
    [0, 'common.network', 'network', true],
    [409, 'git.pr_changed', 'review', false],
    [409, 'runs.runner_offline', 'runner', false],
    [429, 'runs.daily_limit', 'limit', false],
    [409, 'runs.not_ready', 'card', false],
    [500, 'common.unknown', 'unknown', true],
  ])('%i %s leads to %s', (status, code, kind, canRetry) => {
    expect(recoveryFor(new ApiRequestError(status, code))).toMatchObject({ kind, canRetry });
  });

  test('any other error is unknown and may be tried again', () => {
    expect(recoveryFor('boom')).toMatchObject({ code: '', kind: 'unknown', canRetry: true });
  });
});

describe('unsent changes', () => {
  const clientWith = (...states: object[]) =>
    ({
      getMutationCache: () => ({ getAll: () => states.map((state) => ({ state })) }),
    }) as unknown as QueryClient;

  test('counts changes that are held back or were refused once', () => {
    const pending = { status: 'pending', isPaused: false, failureCount: 0 };
    expect(hasUnsentChanges(clientWith(pending, { status: 'success', isPaused: true }))).toBe(
      false,
    );
    expect(hasUnsentChanges(clientWith({ ...pending, isPaused: true }))).toBe(true);
    expect(hasUnsentChanges(clientWith({ ...pending, failureCount: 1 }))).toBe(true);
    vi.spyOn(onlineManager, 'isOnline').mockReturnValue(false);
    expect(hasUnsentChanges(clientWith(pending))).toBe(true);
  });

  test('the browser asks before closing only then', () => {
    let listener: (event: { preventDefault: () => void }) => void = () => {};
    vi.stubGlobal('window', {
      addEventListener: (_type: string, added: typeof listener) => (listener = added),
    });
    const prevent = vi.fn();
    warnBeforeLosingChanges(clientWith());
    listener({ preventDefault: prevent });
    expect(prevent).not.toHaveBeenCalled();
    warnBeforeLosingChanges(clientWith({ status: 'pending', isPaused: true }));
    listener({ preventDefault: prevent });
    expect(prevent).toHaveBeenCalledOnce();
  });
});

describe('push', () => {
  test('needs a secure page with service worker and push', () => {
    vi.stubGlobal('window', { isSecureContext: true, PushManager: {} });
    vi.stubGlobal('navigator', { serviceWorker: {} });
    expect(pushSupported()).toBe(true);
    vi.stubGlobal('navigator', {});
    expect(pushSupported()).toBe(false);
    vi.stubGlobal('window', { isSecureContext: false });
    expect(pushSupported()).toBe(false);
  });

  test('the device id is the start of the hash of the endpoint', async () => {
    expect(await deviceId('abc')).toBe('ba7816bf8f01cfea414140de5dae2223');
  });

  test('reads the current subscription, if there is a worker', async () => {
    const worker = (registration: unknown) =>
      vi.stubGlobal('navigator', {
        serviceWorker: { getRegistration: async () => registration },
      });
    worker(undefined);
    expect(await currentSubscription()).toBeNull();
    worker({ pushManager: { getSubscription: async () => 'sub' } });
    expect(await currentSubscription()).toBe('sub');
  });

  const browser = (permission: string, pushManager: object) => {
    const registered: string[] = [];
    vi.stubGlobal('Notification', { requestPermission: async () => permission });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        register: async (url: string) => void registered.push(url),
        ready: Promise.resolve({ pushManager }),
      },
    });
    return registered;
  };

  test('subscribes nothing without permission', async () => {
    const registered = browser('denied', {});
    const key = vi.fn(async () => 'AAAA');
    expect(await subscribe(key)).toBeNull();
    expect(registered).toEqual([]);
    expect(key).not.toHaveBeenCalled();
  });

  test('subscribes with the decoded key', async () => {
    let given: { applicationServerKey: Uint8Array } | undefined;
    const registered = browser('granted', {
      subscribe: async (options: typeof given) => ((given = options), 'sub'),
    });
    expect(await subscribe(async () => '-_8')).toBe('sub');
    expect(registered).toEqual(['/sw.js']);
    expect([...given!.applicationServerKey]).toEqual([251, 255]);
  });

  test('replaces a subscription of an older key, else reports the failure', async () => {
    let attempts = 0;
    const unsubscribe = vi.fn(async () => true);
    browser('granted', {
      subscribe: async () => {
        if (++attempts === 1) throw new Error('other key');
        return 'new';
      },
      getSubscription: async () => ({ unsubscribe }),
    });
    expect(await subscribe(async () => 'AAAA')).toBe('new');
    expect(unsubscribe).toHaveBeenCalledOnce();

    browser('granted', {
      subscribe: async () => {
        throw new Error('no push service');
      },
      getSubscription: async () => null,
    });
    await expect(subscribe(async () => 'AAAA')).rejects.toThrow('no push service');
  });

  test.each([
    ['Mozilla/5.0 (Linux; Android 16) Chrome/140 Safari/537', 'Chrome (Android)'],
    ['Mozilla/5.0 (iPhone) Version/18 Safari/604', 'Safari (iOS)'],
    ['Mozilla/5.0 (iPad) Safari/604', 'Safari (iOS)'],
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/140 Edg/140', 'Edge (Windows)'],
    ['Mozilla/5.0 (Macintosh; Mac OS X) Firefox/143', 'Firefox (macOS)'],
    ['curl', 'Browser (Linux)'],
  ])('names the device %s', (agent, label) => {
    expect(deviceLabel(agent)).toBe(label);
  });
});
