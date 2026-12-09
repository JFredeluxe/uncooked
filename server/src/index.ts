import { buildApp } from './app.ts';
import { loadConfig, loadEnvFile } from './config.ts';

loadEnvFile();
const config = loadConfig();
const { app, store } = await buildApp(config);

await app.listen({ host: config.host, port: config.port });

const url = config.publicUrl ?? `http://localhost:${config.port}`;
console.log(`Uncooked Alpha 0.1 is running at ${url}`);

if (store.listDevices().length === 0) {
  const { code } = store.createPairCode(24 * 60 * 60 * 1000);
  console.log(`\n  No devices yet. Open the app and enter this setup code:\n\n      ${code}\n\n  It works once and expires in 24 hours.\n`);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.close().then(() => process.exit(0), () => process.exit(1));
  });
}
