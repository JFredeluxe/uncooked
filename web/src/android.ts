// What the Android app adds to the page. Absent in browsers.
export type RingState = 'off' | 'on' | 'notifications' | 'fullscreen' | 'battery';

/** Something the phone wants the app to do: a home screen shortcut or something shared to it. */
export interface Launch {
  do?: 'call' | 'focus' | 'list';
  text?: string;
  images?: { type: string; data: string }[];
}

interface AndroidApp {
  ready: () => void;
  /** JSON of a Launch, or "" when there is nothing new. Missing in the alpha app. */
  takeLaunch?: () => string;
  ringState: () => RingState;
  enableRinging: () => void;
  disableRinging: () => void;
  changeServer: () => void;
}

export const android = (window as unknown as { UncookedAndroid?: AndroidApp }).UncookedAndroid;
