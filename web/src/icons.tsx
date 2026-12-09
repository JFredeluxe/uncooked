import type { ReactNode } from 'react';

const PATHS = {
  back: <path d="M14.5 5l-7 7 7 7" />,
  down: <path d="M6 9.5l6 6 6-6" />,
  right: <path d="M9.5 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  send: <path d="M12 19V5.5M6 11l6-6 6 6" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2.5" fill="currentColor" />,
  check: <path d="M5 12.5l4.5 4.5L19 7" />,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  home: <path d="M4 11.2L12 4.5l8 6.7V19a1.5 1.5 0 0 1-1.5 1.5H15v-5.5H9v5.5H5.5A1.5 1.5 0 0 1 4 19z" />,
  chat: <path d="M12 4c4.7 0 8.5 3.2 8.5 7.2s-3.8 7.2-8.5 7.2c-1 0-2-.15-2.9-.43L4.5 20l1.2-3.6C4.3 15 3.5 13.2 3.5 11.2 3.500 7.200 7.300 4 12 4z" />,
  list: <path d="M9 6.5h11M9 12h11M9 17.5h11M4.2 6.5h.1M4.2 12h.1M4.2 17.5h.1" />,
  person: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4.5 20c1.2-3.8 4-5.500 7.5-5.500s6.300 1.700 7.500 5.500" />
    </>
  ),
  book: <path d="M12 6.500C10.500 5 8.300 4.500 4 4.500v13.500c4.3 0 6.5.5 8 2 1.5-1.5 3.7-2 8-2V4.500c-4.3 0-6.5.5-8 2zM12 6.500V20" />,
  mail: (
    <>
      <rect x="3.500" y="5.500" width="17" height="13" rx="3" />
      <path d="M4.500 7.500l7.500 6 7.500-6" />
    </>
  ),
  steps: <path d="M4 19h4.500v-4.500H13V10h4.500V5H21" />,
  photo: (
    <>
      <rect x="3.500" y="5" width="17" height="14" rx="3.500" />
      <circle cx="8.500" cy="10" r="1.500" />
      <path d="M20.500 15.500L15.500 11 8 19" />
    </>
  ),
  calendar: (
    <>
      <rect x="4" y="5" width="16" height="15.500" rx="3.500" />
      <path d="M4 10h16M8.500 3v4M15.500 3v4" />
    </>
  ),
  camera: (
    <>
      <path d="M3.500 9.500A2 2 0 0 1 5.500 7.500H8l1.500-2.500h5L16 7.500h2.500a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
      <circle cx="12" cy="13" r="3.200" />
    </>
  ),
  spark: <path d="M12 3.500l1.800 6.700 6.700 1.800-6.700 1.800L12 20.500l-1.800-6.700L3.500 12l6.700-1.800z" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.500" />
      <path d="M20 20l-4.200-4.200" />
    </>
  ),
  trash: <path d="M4.500 7h15M9.500 7V4.500h5V7M6.500 7l1 12.500h9l1-12.500" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="8.500" />
      <path d="M12 7.500V12l3 2" />
    </>
  ),
  refresh: <path d="M19.500 12a7.500 7.500 0 1 1-2.300-5.400M19.500 3.500V8H15" />,
  retry: <path d="M4.500 12a7.500 7.500 0 1 0 2.300-5.400M4.500 3.500V8H9" />,
  phone: <path d="M6.600 10.800a15 15 0 0 0 6.600 6.600l2.200-2.200a1 1 0 0 1 1-.25 11.400 11.400 0 0 0 3.600.6 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.500a1 1 0 0 1 1 1 11.400 11.400 0 0 0 .6 3.600 1 1 0 0 1-.25 1z" />,
  mic: <path d="M12 3.500a3 3 0 0 0-3 3V11a3 3 0 0 0 6 0V6.500a3 3 0 0 0-3-3zM5.500 11a6.500 6.500 0 0 0 13 0M12 17.500V21" />,
  micOff: <path d="M4 4l16 16M9 9v2a3 3 0 0 0 5 2.200M15 10V6.500a3 3 0 0 0-5.700-1.300M5.500 11a6.500 6.500 0 0 0 10.200 5.300M18.500 11a6.500 6.500 0 0 1-.4 2.200M12 17.500V21" />,
  alert: <path d="M12 4.500l8.500 15h-17zM12 10v4M12 16.800v.1" />,
  timer: <path d="M10 2.500h4M12 9v4.200l2.600 1.500M18 7.500L19.300 6.200M12 5.500a8 8 0 1 0 0 16 8 8 0 0 0 0-16z" />,
  bookmark: <path d="M6.500 4h11v16L12 16.200 6.500 20z" />,
  pencil: <path d="M5 19l1-4L16.500 4.500a1.800 1.800 0 0 1 2.500 2.500L8.500 17.500 5 19zM14.500 6.500l3 3" />,
  sun: <path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2.500v2M12 19.500v2M4.500 12h-2M21.500 12h-2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M18.700 5.300l-1.400 1.400M6.700 17.300l-1.400 1.400" />,
  repeat: <path d="M17 3.500L20.500 7 17 10.500M20.500 7H8a4.500 4.500 0 0 0-4.500 4.500M7 20.500L3.500 17 7 13.500M3.500 17H16a4.500 4.500 0 0 0 4.500-4.500" />,
  download: <path d="M12 4v11M7 10.500l5 5 5-5M5 20h14" />,
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"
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
