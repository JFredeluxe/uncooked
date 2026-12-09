// What the app can connect to. Calendar feeds (.ics) always work. Google Calendar (read only) works once the
// owner has made a Google client and set it on the server. The rest are listed so it is clear what is and is
// not there, and they stay switched off.
import type { Config } from './config.ts';
import { googleProblem } from './google.ts';

export interface ConnectorInfo {
  id: 'calendar' | 'google' | 'github';
  name: string;
  /** "ready" can be used now. "off" is not built into this version, whatever is configured. */
  status: 'ready' | 'off';
  about: string;
  /** For something that is off: what it would take. */
  needs?: string;
}

export function connectors(config: Config): ConnectorInfo[] {
  const google = googleProblem(config);
  return [
    {
      id: 'calendar', name: 'Calendar feeds', status: 'ready',
      about: 'Read a .ics link or file from Google Calendar, Outlook, Apple, Canvas or a school. Events show on Today and Lyra knows what is on.',
    },
    google === null
      ? {
          id: 'google', name: 'Google Calendar', status: 'ready',
          about: 'Sign in with Google once and your calendar shows on Today. Read only: nothing is ever written to Google. Gmail and Drive are not part of this.',
        }
      : {
          id: 'google', name: 'Google Calendar', status: 'off',
          about: 'Off. Lyra can still read a calendar through its .ics link above. Gmail and Drive are not part of this version.',
          needs: google,
        },
    {
      id: 'github', name: 'GitHub', status: 'off',
      about: 'Off. Nothing is read from or written to GitHub.',
      needs: 'A GitHub token or OAuth app that you create, and the connector itself, which is not part of this version.',
    },
  ];
}
