import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';

export const devices = {
  desktop: { viewport: { width: 1440, height: 940 }, deviceScaleFactor: 1.5 },
  mobile: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 1.5,
    isMobile: true,
    hasTouch: true,
  },
};

export class CheckError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function ensure(condition, code = 'invalid_profile') {
  if (!condition) throw new CheckError(code);
}

function keys(value, expected) {
  return (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.hasOwn(value, key))
  );
}

function slug(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
}

function localPath(value) {
  // Paths are exact, without query strings, escapes, or dot segments.
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(value) &&
    !value.split('/').some((part) => part === '.' || part === '..')
  );
}

function label(value, minimum = 1) {
  return typeof value === 'string' && value.length >= minimum && value.length <= 1024;
}

export function parseJob(project, profile, revision, attempt) {
  ensure(
    /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(project) &&
      slug(profile) &&
      typeof revision === 'string' &&
      /^[a-f0-9]{40}$/.test(revision) &&
      slug(attempt),
    'invalid_job',
  );
  return { project, profile, revision, attempt };
}

async function privateJson(directory, filename, code) {
  try {
    const file = await open(
      join(directory, filename),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await file.stat();
      const contents = Buffer.alloc(65537);
      if (
        !info.isFile() ||
        info.uid !== process.getuid() ||
        (info.mode & 0o077) !== 0 ||
        info.size >= contents.length
      )
        throw new Error();
      const { bytesRead } = await file.read(contents, 0, contents.length, 0);
      if (bytesRead >= contents.length) throw new Error();
      return JSON.parse(contents.toString('utf8', 0, bytesRead));
    } finally {
      await file.close();
    }
  } catch {
    throw new CheckError(code);
  }
}

export async function loadProfile(directory, job) {
  ensure(isAbsolute(directory), 'invalid_registry');
  const registry = await lstat(directory).catch(() => undefined);
  ensure(
    registry?.isDirectory() && registry.uid === process.getuid() && (registry.mode & 0o077) === 0,
    'invalid_registry',
  );
  const profile = await privateJson(
    directory,
    `${job.project}.${job.profile}.json`,
    'profile_unavailable',
  );
  ensure(profile?.enabled === true, 'profile_disabled');
  ensure(
    keys(profile, [
      'enabled',
      'commit',
      'origin',
      'path',
      'browser',
      'device',
      'timeoutMs',
      'locale',
      'dataVersion',
      'testFile',
      'credentialsFile',
      'requests',
    ]),
  );
  ensure(profile.commit === job.revision, 'revision_mismatch');
  ensure(
    typeof profile.origin === 'string' &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(profile.origin) &&
      Number(profile.origin.split(':').at(-1)) <= 65535,
    'preview_isolation_required',
  );
  ensure(
    localPath(profile.path) &&
      profile.browser === 'chromium' &&
      typeof profile.device === 'string' &&
      Object.hasOwn(devices, profile.device) &&
      Number.isInteger(profile.timeoutMs) &&
      profile.timeoutMs >= 500 &&
      profile.timeoutMs <= 60_000 &&
      ['de-DE', 'en-US'].includes(profile.locale) &&
      slug(profile.dataVersion) &&
      typeof profile.testFile === 'string' &&
      /^[-a-z0-9_]{1,64}\.test\.json$/.test(profile.testFile) &&
      typeof profile.credentialsFile === 'string' &&
      /^[-a-z0-9_]{1,64}\.credentials\.json$/.test(profile.credentialsFile) &&
      Array.isArray(profile.requests) &&
      profile.requests.length <= 512 &&
      profile.requests.every(
        (request) =>
          keys(request, ['method', 'path']) &&
          ['GET', 'POST'].includes(request.method) &&
          localPath(request.path),
      ),
  );
  const test = await privateJson(directory, profile.testFile, 'invalid_test_file');
  ensure(
    keys(test, [
      'usernameLabel',
      'passwordLabel',
      'loginButton',
      'authenticatedHeading',
      'actionButton',
      'longText',
      'expectedAlert',
    ]) && Object.entries(test).every(([key, value]) => label(value, key === 'longText' ? 80 : 1)),
    'invalid_test_file',
  );
  return { profile: { ...profile, origin: new URL(profile.origin).origin }, test };
}

export async function loadCredentials(directory, filename) {
  const credentials = await privateJson(directory, filename, 'credentials_unavailable');
  ensure(
    keys(credentials, ['username', 'password']) &&
      Object.values(credentials).every((value) => label(value)),
    'credentials_unavailable',
  );
  return credentials;
}
