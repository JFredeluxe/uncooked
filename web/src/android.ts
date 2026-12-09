// What the Android app adds to the page. Absent in browsers.
export type RingState = 'off' | 'on' | 'notifications' | 'fullscreen' | 'battery';

/** Something the phone wants the app to do: a home screen shortcut or something shared to it. */
export interface Launch {
  do?: 'call' | 'focus' | 'list';
  text?: string;
  images?: { type: string; data: string }[];
}

export type LockState = 'unavailable' | 'off' | 'on';

/** What the phone found the last time the person asked it to look for a newer app. */
export interface UpdateInfo {
  current: string;
  latest: string;
  /** True only when `latest` is higher than `current` and there is a release page to open. */
  newer: boolean;
  url: string;
  /** "" when it worked; "none" no release yet; "offline" could not reach GitHub; "limit" GitHub asked it to wait. */
  note: '' | 'none' | 'offline' | 'limit';
  checkedAt: number;
}

interface AndroidApp {
  ready: () => void;
  /** JSON of a Launch, or "" when there is nothing new. Missing in the alpha app. */
  takeLaunch?: () => string;
  ringState: () => RingState;
  enableRinging: () => void;
  disableRinging: () => void;
  changeServer: () => void;
  /** The screen lock for the app itself. Missing in older builds. */
  lockState?: () => LockState;
  setLock?: (on: boolean) => void;
  /** JSON of an UpdateInfo, or "" before the first check. Missing in older builds. */
  updateState?: () => string;
  checkUpdate?: () => void;
  openUpdate?: () => void;
}

export const android = (window as unknown as { UncookedAndroid?: AndroidApp }).UncookedAndroid;
