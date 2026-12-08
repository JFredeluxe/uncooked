// Chrome and Edge offer installing through an event that fires once, early on.
interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
}

let saved: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  saved = event as InstallPrompt;
  changed();
});
window.addEventListener('appinstalled', () => {
  saved = null;
  changed();
});

export const installer = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  available: () => saved !== null,
  async install() {
    await saved?.prompt();
    saved = null;
    changed();
  },
};

export const isInstalled = () => matchMedia('(display-mode: standalone)').matches;
