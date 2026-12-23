/** `./<language>/<area>.json` modules as namespaces; the file name is the namespace. */
export function byArea(files: Record<string, Record<string, unknown>>) {
  return Object.fromEntries(
    Object.entries(files).map(([path, content]) => [/([^/]+)\.json$/.exec(path)![1]!, content]),
  );
}
