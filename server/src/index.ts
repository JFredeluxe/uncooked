import { buildApp } from './app.ts';
import { loadConfig, loadEnvFile } from './config.ts';

loadEnvFile();
const config = loadConfig();
const { app, store } = await buildApp(config);

await app.listen({ host: config.host, port: config.port });

const url = config.publicUrl ?? `http://localhost:${config.port}`;
console.log(`Uncooked 1.0 is running at ${url}`);

if (!config.supabase && process.env.RENDER) {
  console.warn('SUPABASE_URL and SUPABASE_SECRET_KEY are not set: everything will be lost on the next restart.');
}

// On a cloud host there is no terminal to ask for a code, so every start offers
// one. Only someone who can read the host's logs can see it.
if (store.listDevices().length === 0 || config.supabase) {
  const { code } = store.createPairCode(24 * 60 * 60 * 1000);
  console.log(`\n  To add a device, open the app and enter this setup code:\n\n      ${code}\n\n  It works once and expires in 24 hours.\n`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
