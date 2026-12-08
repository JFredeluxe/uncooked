// Recovery tool for when no paired device is handy: `npm run pair`.
// Needs shell access to the server, which is the point.
import { mkdirSync } from 'node:fs';
import { loadConfig, loadEnvFile } from './config.ts';
import { Vault } from './crypto.ts';
import { Store } from './store.ts';

const [command] = process.argv.slice(2);
if (command !== 'pair') {
  console.error('Usage: node dist/cli.js pair');
  process.exit(1);
}

loadEnvFile();
const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });
const store = new Store(config.dataDir, new Vault(config.dataDir, config.secretKey));
const { code } = store.createPairCode(10 * 60 * 1000);
console.log(`Pairing code (works once, 10 minutes): ${code}`);
store.close();
