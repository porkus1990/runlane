/** AES-256-GCM encryption of the values in the `secrets` table (PLAN 5.5, 8.4). */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Repositories } from '@werkbank/db';
import type { Redactor, Secret } from '@werkbank/shared';
import type { KeySource, MasterKey } from './keys.ts';

export type Sealed = Pick<Secret, 'ciphertext' | 'iv' | 'tag' | 'key_version'>;

export function seal(value: string, { version, key }: MasterKey): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    key_version: version,
  };
}

export function unseal(sealed: Sealed, key: Buffer): string {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

export class VaultError extends Error {}

export interface Vault {
  /** Stores a new secret and returns its id. */
  store(value: string): string;
  replace(id: string, value: string): void;
  /** Decrypts a secret and registers it with the redactor. */
  reveal(id: string): string;
  delete(id: string): void;
}

export function createVault(repos: Repositories, source: KeySource, redactor: Redactor): Vault {
  const encrypt = (value: string): Sealed => {
    const newest = source.keys().at(-1)!;
    // The environment key carries no version; keep the numbering of the stored secrets.
    const version =
      source.kind === 'file'
        ? newest.version
        : Math.max(newest.version, ...repos.secrets.list().map((s) => s.key_version));
    redactor.addSecret(value);
    return seal(value, { key: newest.key, version });
  };

  return {
    store: (value) => repos.secrets.create(encrypt(value)).id,
    replace(id, value) {
      repos.secrets.update(id, encrypt(value));
    },
    reveal(id) {
      const row = repos.secrets.get(id);
      if (!row) throw new VaultError('secret not found');
      const keys = source.keys();
      const match =
        source.kind === 'env' ? keys[0] : keys.find((k) => k.version === row.key_version);
      if (!match) throw new VaultError(`no key for version ${row.key_version}`);
      let value: string;
      try {
        value = unseal(row, match.key);
      } catch {
        throw new VaultError('decryption failed: wrong master key or damaged data');
      }
      redactor.addSecret(value);
      return value;
    },
    delete(id) {
      repos.secrets.delete(id);
    },
  };
}
