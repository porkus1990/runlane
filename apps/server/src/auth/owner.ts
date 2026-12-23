/** Owner account on first start: from the environment, otherwise through a one-time setup link. */
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyBaseLogger } from 'fastify';
import { cliOut } from '../cli-output.ts';
import type { AppContext } from '../context.ts';
import { readEnv } from '../env.ts';
import { hashPassword } from './password.ts';
import { randomToken } from './tokens.ts';

export const SETUP_LINK_FILE = 'setup-link.txt';
const setupLinkPath = (ctx: AppContext) => join(ctx.config.dataDir, SETUP_LINK_FILE);

/** Removes the setup link file after the setup; a failure is reported without the content. */
export function removeSetupLink(ctx: AppContext, log: FastifyBaseLogger): void {
  try {
    rmSync(setupLinkPath(ctx), { force: true });
  } catch (error) {
    log.warn(
      { err: error },
      'Die Datei setup-link.txt konnte nicht gelöscht werden; bitte entfernen.',
    );
  }
}

export async function ensureOwner(
  ctx: AppContext,
  log: FastifyBaseLogger,
  out: (line: string) => void = cliOut,
): Promise<void> {
  const { owner, publicUrl, setupToken, ownerPasswordSet } = ctx.config;
  // The password is only needed for the first start; keeping it in the environment widens exposure.
  const warnPassword = () => {
    if (ownerPasswordSet)
      log.warn(
        'RUNLANE_OWNER_PASSWORD (oder _FILE) ist noch gesetzt, wird aber nicht mehr gebraucht und kann entfernt werden.',
      );
  };
  if (ctx.repos.users.count() > 0) {
    warnPassword();
    return;
  }
  if (owner) {
    ctx.repos.users.create({
      email: owner.email.toLowerCase(),
      name: 'Besitzer',
      password_hash: await hashPassword(owner.password),
      role: 'owner',
    });
    log.info('Besitzerkonto aus RUNLANE_OWNER_EMAIL angelegt.');
    warnPassword();
    return;
  }
  ctx.setupToken = setupToken ?? randomToken();
  // The solo launcher shows the link itself; nothing may print or store it here.
  if (process.send && readEnv(process.env, 'SOLO_LAUNCHER') === '1') return;
  // In the URL fragment, so the token never reaches a request log. The link goes to stdout and to a
  // file (0600) but never into the structured log, which operators ship to collectors.
  const link = `${publicUrl}/setup#token=${ctx.setupToken}`;
  const path = setupLinkPath(ctx);
  let written = false;
  try {
    mkdirSync(ctx.config.dataDir, { recursive: true, mode: 0o700 });
    rmSync(path, { force: true });
    writeFileSync(path, `${link}\n`, { mode: 0o600, flag: 'wx' });
    chmodSync(path, 0o600);
    written = true;
  } catch (error) {
    log.warn({ err: error }, 'Die Datei setup-link.txt konnte nicht geschrieben werden.');
  }
  out(`Ersteinrichtung: ${link}`);
  if (written) out(`Der Link steht auch in ${path} und wird nach der Einrichtung gelöscht.`);
  log.warn('Einrichtung ausstehend. Der Link steht auf stdout und in <Daten>/setup-link.txt.');
}
