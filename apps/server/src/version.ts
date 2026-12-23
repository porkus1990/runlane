import { readEnv } from './env.ts';
import manifest from '../package.json' with { type: 'json' };

export const VERSION = manifest.version;
const revision = readEnv(process.env, 'REVISION') ?? '';
export const REVISION = /^[0-9a-f]{40}$/.test(revision) ? revision : null;
