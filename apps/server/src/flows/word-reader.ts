import { execFile } from 'node:child_process';
import { AppError } from '../errors.ts';

// Only the selected document part enters the text parser. No extraction to disk,
// relationship traversal, macros, includes or document-controlled process arguments.
const reader = String.raw`
import io, resource, sys, zipfile, xml.etree.ElementTree as ET
resource.setrlimit(resource.RLIMIT_CPU, (2,2))
resource.setrlimit(resource.RLIMIT_AS, (128*1024*1024,)*2)
resource.setrlimit(resource.RLIMIT_FSIZE, (0,0))
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read(2000001))) as archive:
    entries = [e for e in archive.infolist() if e.filename == 'word/document.xml']
    if len(entries) != 1 or entries[0].file_size > 2000000 or entries[0].compress_type not in (0,8):
        sys.exit(1)
    xml = archive.read(entries[0]).decode('utf-8-sig')
if '<!' in xml or '\x00' in xml:
    sys.exit(1)
w = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
root = ET.fromstring(xml)
if root.tag != w+'document':
    sys.exit(1)
def walk(el, depth):
    if depth > 50:
        sys.exit(1)
    if el.tag == w+'t':
        return el.text or ''
    if el.tag == w+'tab':
        return '\t'
    if el.tag == w+'br':
        return '\n'
    if el.tag not in [w+x for x in ('body','p','r','tbl','tr','tc')]:
        return ''
    text = ''.join(walk(child,depth+1) for child in el)
    if el.tag == w+'tc':
        return text.strip() + '\t'
    if el.tag in (w+'p',w+'tr'):
        return text.rstrip() + '\n'
    return text
sys.stdout.buffer.write(walk(root.find(w+'body'),0).strip().encode('utf-8'))
`;

export async function extractDocument(bytes: Buffer): Promise<string> {
  const failed = () =>
    new AppError(
      422,
      'flows.file_reader',
      'Geschützter Dokumentleser nicht verfügbar oder ungültiger Inhalt.',
    );
  if (process.platform !== 'linux' || bytes.length > 2_000_000) throw failed();
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/python3',
      ['-I', '-S', '-B', '-c', reader],
      {
        env: {},
        cwd: '/',
        timeout: 4000,
        killSignal: 'SIGKILL',
        maxBuffer: 80000,
        encoding: 'utf8',
      },
      (error, text) => (error || !text ? reject(failed()) : resolve(text)),
    );
    child.stdin!.on('error', () => reject(failed()));
    child.stdin!.end(bytes);
  });
}
