import manifest from '../package.json' with { type: 'json' };

export const VERSION = manifest.version;
export const REVISION = /^[0-9a-f]{40}$/.test(process.env['WERKBANK_REVISION'] ?? '')
  ? process.env['WERKBANK_REVISION']!
  : null;
