import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // node:sqlite still prints an "experimental" notice on Node 22.
    execArgv: ['--disable-warning=ExperimentalWarning'],
  },
});
