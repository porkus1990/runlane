/** The English catalog: one chunk, loaded only when this language is chosen. */
import { byArea } from './areas.ts';

export default byArea(
  import.meta.glob<Record<string, unknown>>('./en/*.json', { eager: true, import: 'default' }),
);
