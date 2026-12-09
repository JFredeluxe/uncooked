import { buildApp } from './app.ts';
import { loadConfig, loadEnvFile } from './config.ts';
import { problemServer } from './problem.ts';
import { VERSION } from './version.ts';

async function start(): Promise<void> {
  const config = loadConfig();
  if (!config.supabase && (process.env.NF_HOSTS !== undefined || process.env.RENDER !== undefined)) {
    // These hosts wipe their disk on every restart.
    throw new Error('Add SUPABASE_URL, SUPABASE_SECRET_KEY and SECRET_KEY, or your data would be lost on restart.');
  }
  const { app, store } = await buildApp(config);

  await app.listen({ host: config.host, port: config.port });

  const url = config.publicUrl ?? `http://localhost:${config.port}`;
  console.log(`Uncooked ${VERSION} is running at ${url}`);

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
}

loadEnvFile();
try {
  await start();
} catch (error) {
  // 0.0.0.0 means a hosted server. On your own computer, just fail loudly.
  if (process.env.HOST !== '0.0.0.0') throw error;
  const { message } = error as Error;
  console.error(`\n  Uncooked can't start: ${message}\n`);
  problemServer(message).listen(Number(process.env.PORT ?? 8787), '0.0.0.0');
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(0));
  // Exit now and then so the host restarts us and we try again (a paused database may be back).
  setTimeout(() => process.exit(1), 5 * 60_000);
}
