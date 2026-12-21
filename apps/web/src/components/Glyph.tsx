export function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      className="shrink-0"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <use href={'/design/icons.svg#' + name} />
    </svg>
  );
}

export function ProjectGlyph({ slug }: { slug: string }) {
  const tint = ['sky', 'mint', 'iris'][slug.charCodeAt(0) % 3];
  return (
    <span className={'ws-icon ' + tint}>
      <Glyph name="FolderOpen" />
    </span>
  );
}
