import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  webDir: string;
  /** Optional. If unset, a key file is generated inside dataDir. */
  secretKey?: string;
  trustProxy: boolean;
  publicUrl?: string;
  /** Optional. When set, data is also kept in Supabase and restored at startup. */
  supabase?: { url: string; key: string };
  backupMs: number;
  mistralBaseUrl: string;
  openrouterBaseUrl: string;
}

/** Reads the .env file at the top of the project, if there is one. */
export function loadEnvFile(): void {
  const file = path.join(here, '../../.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

function supabase(env: NodeJS.ProcessEnv): Config['supabase'] {
  const url = env.SUPABASE_URL?.trim();
  const key = env.SUPABASE_SECRET_KEY?.trim();
  if (!url && !key) return undefined;
  if (!url || !key) throw new Error('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, or neither.');
  // Only the origin matters, so a pasted ".../rest/v1/" still works.
  return { url: new URL(url.includes('://') ? url : `https://${url}`).origin, key };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 8787),
    dataDir: path.resolve(env.DATA_DIR ?? path.join(here, '../../data')),
    webDir: path.resolve(env.WEB_DIR ?? path.join(here, '../../web/dist')),
    secretKey: env.SECRET_KEY || undefined,
    trustProxy: env.TRUST_PROXY === '1',
    // Render tells a service its own address.
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL)?.replace(/\/$/, '') || undefined,
    supabase: supabase(env),
    backupMs: 5000,
    mistralBaseUrl: env.MISTRAL_BASE_URL ?? 'https://api.mistral.ai/v1',
    openrouterBaseUrl: env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
  };
}
