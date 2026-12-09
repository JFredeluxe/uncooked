import { createCipheriv, createDecipheriv, createHash, randomBytes, randomInt, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface Sealed {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
}

/** AES-256-GCM box for the API keys stored in the database. */
export class Vault {
  private readonly key: Buffer;
  /** The SECRET_KEY used before a change, so saved keys can still be read and then locked with the new one. */
  private readonly previous: Buffer | null;

  constructor(dataDir: string, secret?: string, previousSecret?: string) {
    this.previous = previousSecret ? scryptSync(previousSecret, 'uncooked-vault-v1', 32) : null;
    if (secret) {
      this.key = scryptSync(secret, 'uncooked-vault-v1', 32);
      return;
    }
    const file = path.join(dataDir, 'secret.key');
    if (!existsSync(file)) writeFileSync(file, randomBytes(32), { mode: 0o600, flag: 'wx' });
    this.key = readFileSync(file);
    if (this.key.length !== 32) throw new Error(`${file} is damaged: expected 32 bytes`);
  }

  seal(plain: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return { ciphertext, iv, tag: cipher.getAuthTag() };
  }

  open(box: Sealed): string {
    return this.reopen(box).plain;
  }

  /** Like open, and says whether it took the old key, which means it should be sealed again. */
  reopen(box: Sealed): { plain: string; rotate: boolean } {
    const attempt = (key: Buffer) => {
      const decipher = createDecipheriv('aes-256-gcm', key, box.iv);
      decipher.setAuthTag(box.tag);
      return Buffer.concat([decipher.update(box.ciphertext), decipher.final()]).toString('utf8');
    };
    try {
      return { plain: attempt(this.key), rotate: false };
    } catch (error) {
      if (!this.previous) throw error;
      return { plain: attempt(this.previous), rotate: true };
    }
  }
}

const SEAL_MAGIC = Buffer.from('UCB1');

export class SealError extends Error {}

/**
 * Locks backups before they leave the machine. Layout: "UCB1", a 12 byte nonce,
 * a 16 byte tag, then the encrypted bytes. The name of the file is mixed in, so
 * one sealed file cannot be passed off as another.
 */
export class BackupBox {
  private readonly keys: Buffer[];

  constructor(secret: string, previousSecret?: string) {
    this.keys = [secret, ...(previousSecret ? [previousSecret] : [])].map((s) => scryptSync(s, 'uncooked-backup-v1', 32));
  }

  static isSealed(data: Buffer): boolean {
    return data.length > SEAL_MAGIC.length + 28 && data.subarray(0, SEAL_MAGIC.length).equals(SEAL_MAGIC);
  }

  seal(data: Buffer, name: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys[0]!, iv);
    cipher.setAAD(Buffer.from(name));
    const body = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([SEAL_MAGIC, iv, cipher.getAuthTag(), body]);
  }

  open(data: Buffer, name: string): Buffer {
    if (!BackupBox.isSealed(data)) throw new SealError(`${name} is not a sealed backup.`);
    const iv = data.subarray(4, 16);
    const tag = data.subarray(16, 32);
    const body = data.subarray(32);
    for (const key of this.keys) {
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(Buffer.from(name));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(body), decipher.final()]);
      } catch {
        // try the next key
      }
    }
    throw new SealError(
      `${name} can't be unlocked. SECRET_KEY is different from the one that saved it, or the file was changed. ` +
        'Put the old SECRET_KEY back (or set it as SECRET_KEY_PREVIOUS).',
    );
  }
}

export const hashToken = (value: string): string => createHash('sha256').update(value).digest('hex');

export const newToken = (): string => randomBytes(32).toString('base64url');

// No 0/O or 1/I, so codes are easy to read off one screen and type on another.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function newPairCode(): string {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

export const normalizeCode = (value: string): string => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
