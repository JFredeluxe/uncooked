// What the Android app adds to the page. Absent in browsers.
export type RingState = 'off' | 'on' | 'notifications' | 'fullscreen' | 'battery';

interface AndroidApp {
  ready: () => void;
  ringState: () => RingState;
  enableRinging: () => void;
  disableRinging: () => void;
  changeServer: () => void;
}

export const android = (window as unknown as { UncookedAndroid?: AndroidApp }).UncookedAndroid;
