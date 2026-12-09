// What the app can connect to. Only the calendar feed (.ics) is built. The others are
// listed so it is clear what is and is not there, and they stay switched off.
import type { Config } from './config.ts';

export interface ConnectorInfo {
  id: 'calendar' | 'google' | 'github';
  name: string;
  /** "ready" can be used now. "off" is not built into this version, whatever is configured. */
  status: 'ready' | 'off';
  about: string;
  /** For something that is off: what it would take. */
  needs?: string;
}

export function connectors(_config: Config): ConnectorInfo[] {
  return [
    {
      id: 'calendar', name: 'Calendar feeds', status: 'ready',
      about: 'Read a .ics link or file from Google Calendar, Outlook, Apple, Canvas or a school. Events show on Today and Lyra knows what is on.',
    },
    {
      id: 'google', name: 'Google Calendar, Gmail and Drive', status: 'off',
      about: 'Off. Lyra can read a calendar through its .ics link above without this.',
      needs: 'A Google OAuth client that you create, and the connector itself, which is not part of this version.',
    },
    {
      id: 'github', name: 'GitHub', status: 'off',
      about: 'Off. Nothing is read from or written to GitHub.',
      needs: 'A GitHub token or OAuth app that you create, and the connector itself, which is not part of this version.',
    },
  ];
}
