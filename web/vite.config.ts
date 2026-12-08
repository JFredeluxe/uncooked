import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    // In development the app talks to the server on its usual port.
    // changeOrigin stays off so the server's same-origin check still matches.
    proxy: { '/api': { target: 'http://127.0.0.1:8787', ws: true } },
  },
});
