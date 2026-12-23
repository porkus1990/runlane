import icons from './icons.svg?raw';

// Only static, build-time icon paths are inserted. Never interpret a service's name as markup.
const symbols = new Map(
  Array.from(icons.matchAll(/<symbol id="([^"]+)"[^>]*>(.*?)<\/symbol>/gs), (m) => [m[1]!, m[2]!]),
);
const paths = (name: string) => ({ __html: symbols.get(name) ?? '' });

export function Glyph({ name, size = 18 }: { name: string; size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      dangerouslySetInnerHTML={paths(name)}
    />
  );
}

export function initials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => Array.from(part)[0])
    .join('')
    .toUpperCase();
}

export function ProjectGlyph({ index, small = false }: { index: number; small?: boolean }) {
  const [icon, color] = (
    [
      ['TrainFront', 'blue'],
      ['MountainSnow', 'green'],
      ['Layers', 'purple'],
    ] as const
  )[index % 3] ?? ['Layers', 'purple'];
  return (
    <span className={'projecticon ' + color + (small ? ' small' : '')}>
      <Glyph name={icon} size={small ? 15 : 21} />
    </span>
  );
}
export function Mark({ name, color, size = 28 }: { name: string; color: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      width={size}
      height={size}
      fill={color}
      dangerouslySetInnerHTML={paths(name)}
    />
  );
}
export function AgentIcon({ executor }: { executor: string }) {
  return (
    <span className="agenticon">
      {executor === 'claude-code' || executor === 'agent-sdk' ? (
        <Mark name="claude" color="var(--logo-claude)" size={23} />
      ) : (
        <span className="codex">
          <Glyph name="SquareTerminal" size={21} />
        </span>
      )}
    </span>
  );
}

export const KIND_ICONS = {
  code: 'CodeXml',
  new_project: 'CirclePlus',
  action: 'Zap',
  research: 'Search',
  plugin_build: 'Blocks',
  custom: 'Layers',
} as const;
