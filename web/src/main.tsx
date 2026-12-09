import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/onest';
import '@onlymoein/liquidglass/styles.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { android } from './android.ts';
import { App } from './App.tsx';
import './install.ts';
import './styles.css';

if (android) document.documentElement.classList.add('in-android');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
