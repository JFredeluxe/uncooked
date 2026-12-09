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
  /** The SECRET_KEY from before a change. Lets the old backup and saved keys be read, then locked with the new one. */
  previousSecretKey?: string;
  trustProxy: boolean;
  publicUrl?: string;
  /** Optional. When set, data is also kept in Supabase and restored at startup. */
  supabase?: { url: string; key: string };
  backupMs: number;
  /** The most Vault may ever hold, and the most one file may be. The owner picks a lower limit in settings. */
  vaultMaxBytes: number;
  vaultFileBytes: number;
  mistralBaseUrl: string;
  openrouterBaseUrl: string;
  /** From the owner's own Google Cloud project. Without both, the Google connector stays off. */
  googleClientId?: string;
  googleClientSecret?: string;
  /** Only for tests: stands in for Google's own addresses. */
  googleBaseUrl?: string;
}

/** Reads the .env file at the top of the project, if there is one. */
export function loadEnvFile(): void {
  const file = path.join(here, '../../.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

// Values get pasted with quotes, spaces or the whole "NAME=value" line.
const pasted = (value: string | undefined): string =>
  (value ?? '').trim().replace(/^SUPABASE_[A-Z_]+=/, '').replace(/^["']+|["']+$/g, '').trim();

function supabase(env: NodeJS.ProcessEnv): Config['supabase'] {
  let url = pasted(env.SUPABASE_URL);
  const key = pasted(env.SUPABASE_SECRET_KEY);
  if (!url && !key) return undefined;
  if (!url || !key) throw new Error('Set both SUPABASE_URL and SUPABASE_SECRET_KEY, or neither.');
  if (/^(sb_|eyJ)/.test(url) || /^https?:/.test(key)) {
    throw new Error('SUPABASE_URL and SUPABASE_SECRET_KEY look swapped.');
  }
  // The dashboard address, or just the project id, say which project is meant.
  const project = /supabase\.com\/dashboard\/project\/([a-z0-9]{20})/.exec(url)?.[1] ?? /^[a-z0-9]{20}$/.exec(url)?.[0];
  if (project) url = `https://${project}.supabase.co`;
  try {
    // Only the origin matters, so a pasted ".../rest/v1/" still works.
    return { url: new URL(url.includes('://') ? url : `https://${url}`).origin, key };
  } catch {
    throw new Error('SUPABASE_URL should look like https://abcd.supabase.co');
  }
}

/** Northflank lists a service's own domain names here. */
const northflankUrl = (env: NodeJS.ProcessEnv): string | undefined => {
  const host = env.NF_HOSTS?.split(/[,\s]+/).find((name) => name.endsWith('.code.run'));
  return host ? `https://${host}` : undefined;
};

/** A size in megabytes from the environment, with a sensible default when it is missing or nonsense. */
const megabytes = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Math.round((Number.isFinite(n) && n >= 1 ? n : fallback) * 1024 * 1024);
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.HOST ?? '127.0.0.1',
    port: Number(env.PORT ?? 8787),
    dataDir: path.resolve(env.DATA_DIR ?? path.join(here, '../../data')),
    webDir: path.resolve(env.WEB_DIR ?? path.join(here, '../../web/dist')),
    secretKey: env.SECRET_KEY || undefined,
    previousSecretKey: env.SECRET_KEY_PREVIOUS || undefined,
    // Northflank always puts its own load balancer in front.
    trustProxy: env.TRUST_PROXY === '1' || (env.TRUST_PROXY === undefined && env.NF_HOSTS !== undefined),
    // Render and Northflank tell a service its own address.
    publicUrl: (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || northflankUrl(env))?.replace(/\/$/, '') || undefined,
    supabase: supabase(env),
    backupMs: 5000,
    vaultMaxBytes: megabytes(env.VAULT_MAX_MB, 500),
    vaultFileBytes: megabytes(env.VAULT_FILE_MAX_MB, 15),
    mistralBaseUrl: env.MISTRAL_BASE_URL ?? 'https://api.mistral.ai/v1',
    openrouterBaseUrl: env.OPENROUTER_BASE_URL ?? 'https://openrouter.ai/api/v1',
    googleClientId: pasted(env.GOOGLE_CLIENT_ID) || undefined,
    googleClientSecret: pasted(env.GOOGLE_CLIENT_SECRET) || undefined,
    googleBaseUrl: env.GOOGLE_BASE_URL?.replace(/\/$/, '') || undefined,
  };
}
