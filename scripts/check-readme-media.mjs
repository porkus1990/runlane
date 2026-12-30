/** Check the currently linked workspace PNGs; visual and hosted checks remain manual. */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const result = [];
for (const [file, language] of [
  ['README.md', 'de'],
  ['README.en.md', 'en'],
]) {
  const text = readFileSync(file, 'utf8');
  const pictures = [...text.matchAll(/<picture>([\s\S]*?)<\/picture>/g)];
  // The task order picture so far only exists in German.
  const names = ['home', 'board', 'review', 'apps', ...(language === 'de' ? ['order'] : [])];
  if (pictures.length !== names.length)
    throw new Error(`${file}: expected ${names.length} pictures`);
  for (const [i, picture] of pictures.entries()) {
    const mobile = picture[1].match(/srcset="([^"]+)"/),
      desktop = picture[1].match(/<img\s+src="([^"]+)"\s+alt="([^"]+)"/);
    if (!mobile || !desktop || !desktop[2].trim())
      throw new Error(`${file}: missing image, source or alt text`);
    for (const [width, path] of [
      [390, mobile[1]],
      [1440, desktop[1]],
    ]) {
      const expected = `docs/media/workspace/${language}/${names[i]}-${width}.png`;
      if (path !== expected)
        throw new Error(`${file}: expected exact path ${expected}, got ${path}`);
      const bytes = readFileSync(path);
      if (
        !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        bytes.toString('ascii', 12, 16) !== 'IHDR'
      )
        throw new Error(`${path}: invalid PNG`);
      result.push({
        path,
        alt: desktop[2],
        bitmapWidth: bytes.readUInt32BE(16),
        bitmapHeight: bytes.readUInt32BE(20),
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
    }
  }
}
console.log(
  JSON.stringify(
    {
      cases: result,
      open: [
        'Hosted rendering, image content, accessibility and current source approval require separate checks',
      ],
    },
    null,
    2,
  ),
);
