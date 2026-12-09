// Keeps Lyra's data in Supabase Storage, for hosts whose disk is wiped on every
// restart. The server still works from its local SQLite file; this copies that
// file up whenever it changes and brings it back down at boot.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { BackupBox } from './crypto.ts';

const BUCKET = 'uncooked';
/** Locked with SECRET_KEY before it leaves this machine. */
const SEALED = 'lyra.db.enc';
/** What Uncooked 2.0 wrote: gzip only, readable by anyone with the bucket. Still read, never written. */
const LEGACY = 'lyra.db.gz';
const HISTORY = 'history/';
const KEEP_HISTORY = 7;
const IMAGES_SEALED = 'images-enc/';
const VAULT_SEALED = 'vault-enc/';
const IMAGES_LEGACY = 'images/';
const AAD_DB = 'lyra.db';
const TIMEOUT_MS = 30_000;

export type RestoredFrom = 'sealed' | 'history' | 'legacy' | 'none';

/** Throws unless the file is a whole, healthy SQLite database. */
export function checkDatabase(file: string): { tables: number } {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const rows = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (rows.length !== 1 || rows[0]!.integrity_check !== 'ok') {
      throw new Error(rows.map((r) => r.integrity_check).slice(0, 3).join('; '));
    }
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number };
    return { tables: n };
  } catch (error) {
    throw new Error(`The saved copy is damaged: ${(error as Error).message}`, { cause: error });
  } finally {
    db?.close();
  }
}

export class Cloud {
  private readonly url: string;
  private readonly key: string;
  private readonly box: BackupBox;
  /** Where the database came from at startup. */
  restoredFrom: RestoredFrom = 'none';

  constructor(url: string, key: string, box: BackupBox) {
    if (key.startsWith('sb_publishable_')) {
      throw new Error('SUPABASE_SECRET_KEY holds the publishable key. Use the secret key (sb_secret_…).');
    }
    this.url = url;
    this.key = key;
    this.box = box;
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

  /** Names under a folder, like "history/". */
  async list(prefix: string): Promise<string[]> {
    const response = await this.call(
      'POST',
      `object/list/${BUCKET}`,
      JSON.stringify({ prefix: prefix.replace(/\/$/, ''), limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } }),
      { 'content-type': 'application/json' },
    );
    if (!response.ok) return this.fail(`list ${prefix}`, response);
    const rows = (await response.json()) as { name?: string; id?: string | null }[];
    // Folders come back too, with no id. Only the top level cares about them.
    return rows.filter((r) => r.name && (prefix === '' || r.id !== null)).map((r) => `${prefix}${r.name}`);
  }

  async putSealed(name: string, data: Buffer, aad: string): Promise<void> {
    await this.upload(name, this.box.seal(data, aad));
  }

  /** null when there is no such file; throws SealError when it can't be unlocked. */
  async getSealed(name: string, aad: string): Promise<Buffer | null> {
    const raw = await this.download(name);
    return raw ? this.box.open(raw, aad) : null;
  }

  async putImage(id: string, data: Buffer): Promise<void> {
    await this.putSealed(`${IMAGES_SEALED}${id}`, data, `image:${id}`);
  }

  async putVault(id: string, data: Buffer): Promise<void> {
    await this.putSealed(`${VAULT_SEALED}${id}`, data, `vault:${id}`);
  }

  async getVault(id: string): Promise<Buffer | null> {
    return this.getSealed(`${VAULT_SEALED}${id}`, `vault:${id}`);
  }

  async removeVault(ids: string[]): Promise<void> {
    await this.remove(ids.map((id) => `${VAULT_SEALED}${id}`));
  }

  /** Sealed copy first; a photo saved by Uncooked 2.0 is still found, and locked on the way. */
  async getImage(id: string): Promise<Buffer | null> {
    const sealed = await this.getSealed(`${IMAGES_SEALED}${id}`, `image:${id}`);
    if (sealed) return sealed;
    const legacy = await this.download(`${IMAGES_LEGACY}${id}`);
    if (legacy) await this.putImage(id, legacy).catch(() => {});
    return legacy;
  }

  async removeImages(ids: string[]): Promise<void> {
    await this.remove(ids.flatMap((id) => [`${IMAGES_SEALED}${id}`, `${IMAGES_LEGACY}${id}`]));
  }

  /** True while the unlocked copy from Uncooked 2.0 is still in the bucket. */
  async hasLegacy(): Promise<boolean> {
    const [top, images] = await Promise.all([this.list(''), this.list(IMAGES_LEGACY)]);
    return top.includes(LEGACY) || images.length > 0;
  }

  /**
   * Locks every photo and the old database copy, then deletes the unlocked originals.
   * Stops before deleting anything if one of them can't be locked.
   */
  async retireLegacy(): Promise<{ images: number; database: boolean }> {
    const names = await this.list(IMAGES_LEGACY);
    for (const name of names) {
      const id = name.slice(IMAGES_LEGACY.length);
      const data = await this.download(name);
      if (data) await this.putImage(id, data);
    }
    if (!(await this.download(SEALED))) {
      throw new Error('There is no locked backup yet, so the old copy stays. Try again in a minute.');
    }
    const database = (await this.download(LEGACY)) !== null;
    await this.remove([...names, LEGACY]);
    return { images: names.length, database };
  }

  /** Reads the newest healthy copy into a scratch file, or throws. */
  private async candidate(dataDir: string): Promise<{ file: string; from: RestoredFrom } | null> {
    const scratch = path.join(dataDir, 'restoring.db');
    const tryData = (data: Buffer): boolean => {
      rmSync(scratch, { force: true });
      writeFileSync(scratch, data, { mode: 0o600 });
      try {
        checkDatabase(scratch);
        return true;
      } catch {
        rmSync(scratch, { force: true });
        return false;
      }
    };

    // Anything that goes wrong reaching Supabase throws out of here. Anything wrong
    // with what came back (wrong key, cut short, changed) is a damaged copy.
    const unpack = (raw: Buffer): Buffer => gunzipSync(this.box.open(raw, AAD_DB));
    let firstProblem: Error | null = null;
    const sealed = await this.download(SEALED);
    if (sealed) {
      try {
        if (tryData(unpack(sealed))) return { file: scratch, from: 'sealed' };
        firstProblem = new Error('The saved copy is damaged.');
      } catch (error) {
        firstProblem = error as Error;
      }
    }

    if (firstProblem) {
      // Damaged or changed on its way back: an older dated copy is better than none.
      for (const name of (await this.list(HISTORY)).sort().reverse()) {
        const raw = await this.download(name);
        try {
          if (raw && tryData(unpack(raw))) {
            console.error(`Restored ${name} because the newest backup couldn't be used: ${firstProblem.message}`);
            return { file: scratch, from: 'history' };
          }
        } catch {
          // try the next one
        }
      }
      throw firstProblem;
    }

    const legacy = await this.download(LEGACY);
    if (!legacy) return null;
    if (!tryData(gunzipSync(legacy))) throw new Error(`${LEGACY} is damaged, so nothing was restored.`);
    return { file: scratch, from: 'legacy' };
  }

  /**
   * Run before the database is opened. If the saved copy can't be read this
   * throws, so the server never starts empty and then overwrites it.
   */
  async restore(dataDir: string): Promise<void> {
    await this.ensureBucket();
    const found = await this.candidate(dataDir);
    if (!found) return;
    const file = path.join(dataDir, 'lyra.db');
    if (existsSync(file)) renameSync(file, `${file}.before-restore`);
    for (const suffix of ['-wal', '-shm']) rmSync(file + suffix, { force: true });
    renameSync(found.file, file);
    this.restoredFrom = found.from;
  }

  /** Dated copies, newest last, kept so one bad save can't be the only copy. */
  async keepHistory(day: string, packed: Buffer): Promise<void> {
    await this.putSealed(`${HISTORY}lyra-${day}.enc`, packed, AAD_DB);
    const names = (await this.list(HISTORY)).sort();
    await this.remove(names.slice(0, Math.max(0, names.length - KEEP_HISTORY)));
  }

  /** Downloads the saved copy, unlocks it and checks it, without touching the live database. */
  async verify(dataDir: string): Promise<{ bytes: number; tables: number }> {
    const sealed = await this.download(SEALED);
    if (!sealed) throw new Error('There is no locked backup yet.');
    const data = gunzipSync(this.box.open(sealed, AAD_DB));
    const scratch = path.join(dataDir, 'verify.db');
    rmSync(scratch, { force: true });
    writeFileSync(scratch, data, { mode: 0o600 });
    try {
      return { bytes: sealed.length, tables: checkDatabase(scratch).tables };
    } finally {
      rmSync(scratch, { force: true });
    }
  }

  async putDatabase(packed: Buffer): Promise<void> {
    await this.putSealed(SEALED, packed, AAD_DB);
  }
}

// Storage reports a missing file either as 404, or as 400 with 404 in the body.
async function missing(response: Response): Promise<boolean> {
  if (response.status === 404) return true;
  if (response.status !== 400) return false;
  const body = (await response.clone().json().catch(() => null)) as { statusCode?: unknown; error?: unknown } | null;
  return String(body?.statusCode) === '404' || body?.error === 'not_found';
}

export interface BackupStatus {
  lastSavedAt: number | null;
  lastError: string | null;
  lastBytes: number | null;
  lastVerified: { at: number; ok: boolean; message: string } | null;
  restoredFrom: RestoredFrom;
}

/** Uploads a locked, consistent copy of the database whenever it has changed. */
export class Backup {
  private readonly cloud: Cloud;
  private readonly db: DatabaseSync;
  private readonly scratch: string;
  private readonly dataDir: string;
  private saved = -1;
  private queue: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private historyDay = '';
  private status: BackupStatus;

  constructor(cloud: Cloud, db: DatabaseSync, dataDir: string) {
    this.cloud = cloud;
    this.db = db;
    this.dataDir = dataDir;
    this.scratch = path.join(dataDir, 'snapshot.db');
    this.status = { lastSavedAt: null, lastError: null, lastBytes: null, lastVerified: null, restoredFrom: cloud.restoredFrom };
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

  info(): BackupStatus {
    return { ...this.status };
  }

  /** One upload at a time, so an older copy can never land after a newer one. */
  flush(): Promise<void> {
    const run = this.queue.then(() => this.save());
    this.queue = run.catch(() => {});
    return run;
  }

  /** Pulls the saved copy back down and checks it opens. Proof the backup can be restored. */
  async verify(): Promise<BackupStatus['lastVerified']> {
    await this.flush().catch(() => {});
    let result: NonNullable<BackupStatus['lastVerified']>;
    try {
      const { bytes, tables } = await this.cloud.verify(this.dataDir);
      result = { at: Date.now(), ok: true, message: `Opened fine: ${tables} tables, ${Math.round(bytes / 1024)} KB.` };
    } catch (error) {
      result = { at: Date.now(), ok: false, message: (error as Error).message };
    }
    this.status.lastVerified = result;
    return result;
  }

  private async save(): Promise<void> {
    const { n } = this.db.prepare('SELECT total_changes() AS n').get() as { n: number };
    if (n === this.saved) return;
    try {
      rmSync(this.scratch, { force: true });
      this.db.prepare('VACUUM INTO ?').run(this.scratch);
      const packed = gzipSync(readFileSync(this.scratch));
      rmSync(this.scratch, { force: true });
      await this.cloud.putDatabase(packed);
      this.saved = n;
      this.status.lastSavedAt = Date.now();
      this.status.lastBytes = packed.length;
      this.status.lastError = null;
      const day = new Date().toISOString().slice(0, 10);
      if (day !== this.historyDay) {
        await this.cloud.keepHistory(day, packed);
        this.historyDay = day;
      }
    } catch (error) {
      this.status.lastError = (error as Error).message;
      throw error;
    } finally {
      rmSync(this.scratch, { force: true });
    }
  }
}
