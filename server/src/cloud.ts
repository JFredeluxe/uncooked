// Keeps Lyra's data in Supabase Storage, for hosts whose disk is wiped on every
// restart. The server still works from its local SQLite file; this copies that
// file up whenever it changes and brings it back down at boot.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';

const BUCKET = 'uncooked';
const SNAPSHOT = 'lyra.db.gz';
const TIMEOUT_MS = 30_000;

export class Cloud {
  private readonly url: string;
  private readonly key: string;

  constructor(url: string, key: string) {
    if (key.startsWith('sb_publishable_')) {
      throw new Error('SUPABASE_SECRET_KEY holds the publishable key. Use the secret key (sb_secret_…).');
    }
    this.url = url;
    this.key = key;
  }

  private async call(method: string, route: string, body?: Buffer | string, headers: Record<string, string> = {}) {
    try {
      return await fetch(`${this.url}/storage/v1/${route}`, {
        method,
        body: typeof body === 'string' || body === undefined ? body : new Uint8Array(body),
        // New secret keys go in "apikey" only; Supabase reads a Bearer value as a
        // login token and rejects them. Old service_role keys are such a token.
        headers: {
          apikey: this.key,
          ...(this.key.startsWith('sb_') ? {} : { authorization: `Bearer ${this.key}` }),
          ...headers,
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(`Can't reach Supabase at ${this.url}. Is the project paused, or the URL wrong?`, { cause: error });
    }
  }

  private async fail(what: string, response: Response): Promise<never> {
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    throw new Error(`Supabase would not ${what} (${response.status}) ${detail}`);
  }

  /** Creates the private bucket on first run, and refuses to use a public one. */
  async ensureBucket(): Promise<void> {
    const found = await this.call('GET', `bucket/${BUCKET}`);
    if (found.ok) {
      const bucket = (await found.json()) as { public?: boolean };
      if (bucket.public) throw new Error(`The "${BUCKET}" bucket is public. Make it private in Supabase first.`);
      return;
    }
    if (!(await missing(found))) await this.fail('check the storage bucket', found);
    const made = await this.call('POST', 'bucket', JSON.stringify({ id: BUCKET, name: BUCKET, public: false }), {
      'content-type': 'application/json',
    });
    if (!made.ok) await this.fail('create the storage bucket', made);
  }

  /** null means "there is no such file". Every other problem throws. */
  async download(name: string): Promise<Buffer | null> {
    // A unique query skips Supabase's cache, which could hand back an older copy.
    const response = await this.call('GET', `object/${BUCKET}/${name}?cacheNonce=${Date.now()}`);
    if (response.ok) return Buffer.from(await response.arrayBuffer());
    if (await missing(response)) return null;
    return this.fail(`send ${name}`, response);
  }

  async upload(name: string, data: Buffer): Promise<void> {
    const response = await this.call('POST', `object/${BUCKET}/${name}`, data, {
      'content-type': 'application/octet-stream',
      'x-upsert': 'true',
      'cache-control': 'max-age=0',
    });
    if (!response.ok) await this.fail(`save ${name}`, response);
  }

  async remove(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const response = await this.call('DELETE', `object/${BUCKET}`, JSON.stringify({ prefixes: names }), {
      'content-type': 'application/json',
    });
    if (!response.ok) await this.fail('delete files', response);
  }

  /**
   * Run before the database is opened. If the saved copy can't be read this
   * throws, so the server never starts empty and then overwrites it.
   */
  async restore(dataDir: string): Promise<void> {
    await this.ensureBucket();
    const packed = await this.download(SNAPSHOT);
    if (!packed) return;
    const data = gunzipSync(packed);
    const file = path.join(dataDir, 'lyra.db');
    if (existsSync(file)) renameSync(file, `${file}.before-restore`);
    for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
    writeFileSync(file, data, { mode: 0o600 });
  }
}

// Storage reports a missing file either as 404, or as 400 with 404 in the body.
async function missing(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  if (response.status !== 400) return false;
  const body = (await response.clone().json().catch(() => null)) as { statusCode?: unknown; error?: unknown } | null;
  return String(body?.statusCode) === '404' || body?.error === 'not_found';
}

/** Uploads a consistent copy of the database whenever it has changed. */
export class Backup {
  private readonly cloud: Cloud;
  private readonly db: DatabaseSync;
  private readonly scratch: string;
  private saved = -1;
  private queue: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  constructor(cloud: Cloud, db: DatabaseSync, dataDir: string) {
    this.cloud = cloud;
    this.db = db;
    this.scratch = path.join(dataDir, 'snapshot.db');
  }

  start(everyMs: number): void {
    this.timer = setInterval(() => {
      this.flush().catch((error: Error) => console.error(`Backup failed, will retry: ${error.message}`));
    }, everyMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** One upload at a time, so an older copy can never land after a newer one. */
  flush(): Promise<void> {
    const run = this.queue.then(() => this.save());
    this.queue = run.catch(() => {});
    return run;
  }

  private async save(): Promise<void> {
    const { n } = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    if (n === this.saved) return;
    rmSync(this.scratch, { force: true });
    this.db.prepare('VACUUM INTO ?').run(this.scratch);
    const packed = gzipSync(readFileSync(this.scratch));
    rmSync(this.scratch, { force: true });
    await this.cloud.upload(SNAPSHOT, packed);
    this.saved = n;
  }
}
