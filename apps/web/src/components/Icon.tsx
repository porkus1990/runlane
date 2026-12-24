const paths = {
  menu: 'M3 6h18M3 12h18M3 18h18',
  plus: 'M5 12h14M12 5v14',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  filter: 'M3 7h5m5 0h8M3 17h10m5 0h3M8 5h5v4H8zM13 15h5v4h-5z',
  code: 'M6 7l-5 5 5 5M18 7l5 5-5 5M14 4l-4 16',
  left: 'M15 6l-6 6 6 6',
  right: 'M9 6l6 6-6 6',
  more: 'M4 12h1m6 0h1m6 0h1',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
};
export function Icon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden
      className="size-[1.15em] shrink-0"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
