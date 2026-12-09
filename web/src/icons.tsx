import type { ReactNode } from 'react';

const PATHS = {
  back: <path d="M15 5l-7 7 7 7" />,
  down: <path d="M5 9l7 7 7-7" />,
  right: <path d="M9 5l7 7-7 7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  send: <path d="M12 19V5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  more: (
    <g fill="currentColor" stroke="none">
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </g>
  ),
  tasks: <path d="M4 6.5l1.5 1.5L8.500 5M4 12.500l1.5 1.5 3-3M4 18.500L5.500 20l3-3M12 7h8M12 13h8M12 19h8" />,
  photo: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <circle cx="8.5" cy="10" r="1.5" />
      <path d="M21 16l-5-5-8 8" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="16" rx="2" />
      <path d="M4 10h16M8 3v4M16 3v4" />
    </>
  ),
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  spark: <path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M20 20l-4.2-4.2" />
    </>
  ),
  trash: <path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  refresh: <path d="M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5" />,
  retry: <path d="M4 12a8 8 0 1 0 2.5-5.8M4 3v5h5" />,
  phone: <path d="M6.600 10.800a15 15 0 0 0 6.600 6.600l2.200-2.200a1 1 0 0 1 1-.25 11.400 11.400 0 0 0 3.600.6 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.500a1 1 0 0 1 1 1 11.400 11.400 0 0 0 .6 3.600 1 1 0 0 1-.25 1z" />,
  mic: <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3" />,
  micOff: <path d="M4 4l16 16M9 9v2a3 3 0 0 0 5 2.200M15 10V6a3 3 0 0 0-5.700-1.300M5 11a7 7 0 0 0 11 5.700M19 11a7 7 0 0 1-.4 2.300M12 18v3" />,
  alert: <path d="M12 4l9 16H3zM12 10v4M12 17.200v.1" />,
  timer: <path d="M10 2.500h4M12 8.500V13l2.500 1.500M18.200 7.300l1.300-1.300M12 5.500a8 8 0 1 0 0 16 8 8 0 0 0 0-16z" />,
  bookmark: <path d="M6.500 4h11v16.500L12 16.500l-5.500 4z" />,
  sun: <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.500v2M12 19.500v2M4.500 12h-2M21.500 12h-2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M18.700 5.300l-1.400 1.400M6.700 17.300l-1.400 1.400" />,
  repeat: <path d="M17 3l3.500 3.500L17 10M20.500 6.500H8a4.500 4.500 0 0 0-4.500 4.500M7 21l-3.500-3.500L7 14M3.500 17.500H16a4.500 4.500 0 0 0 4.500-4.500" />,
  bell: <path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 2h-15zM10 21h4" />,
  download: <path d="M12 4v11M7 10.500l5 5 5-5M5 20h14" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** One tick: the server has it. Two: Lyra has read it. */
export function Ticks({ read }: { read: boolean }) {
  return (
    <svg
      className={read ? 'ticks read' : 'ticks'} width="14" height="10" viewBox="0 0 14 10" fill="none"
      stroke="currentColor" strokeWidth="1.4" role="img" aria-label={read ? 'Read' : 'Sent'}
    >
      <path d={read ? 'M1 5.5L3.5 8 9 1.5M6.5 8L12.5 1.5' : 'M4 5.5L6.5 8 12 1.5'} />
    </svg>
  );
}
