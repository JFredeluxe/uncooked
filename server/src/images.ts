import { mkdirSync } from 'node:fs';
import { readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Cloud } from './cloud.ts';
import type { Store } from './store.ts';

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGES_PER_MESSAGE = 4;

/** Trust the file's first bytes, not the content-type the client claims. */
export function sniffImage(data: Buffer): string | null {
  if (data.length < 12) return null;
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (/^GIF8[79]a$/.test(data.toString('ascii', 0, 6))) return 'image/gif';
  return null;
}

export class Images {
  private readonly dir: string;
  private readonly store: Store;
  private readonly cloud: Cloud | null;

  constructor(dataDir: string, store: Store, cloud: Cloud | null = null) {
    this.dir = path.join(dataDir, 'images');
    this.store = store;
    this.cloud = cloud;
    mkdirSync(this.dir, { recursive: true });
  }

  async save(data: Buffer, mime: string): Promise<string> {
    const id = this.store.addImage(mime);
    await writeFile(path.join(this.dir, id), data, { mode: 0o600 });
    await this.cloud?.upload(`images/${id}`, data);
    return id;
  }

  /** Only ids that exist in the database are ever turned into file paths. */
  async read(id: string): Promise<{ data: Buffer; mime: string } | null> {
    const mime = this.store.imageMime(id);
    if (!mime) return null;
    const file = path.join(this.dir, id);
    try {
      return { data: await readFile(file), mime };
    } catch {
      // After a restart on a wiped disk, photos come back one at a time as they're needed.
      const data = await this.cloud?.download(`images/${id}`).catch(() => null);
      if (!data) return null;
      await writeFile(file, data, { mode: 0o600 });
      return { data, mime };
    }
  }

  async dataUrl(id: string): Promise<string | null> {
    const image = await this.read(id);
    return image ? `data:${image.mime};base64,${image.data.toString('base64')}` : null;
  }

  async remove(ids: string[]): Promise<void> {
    await Promise.all(ids.map((id) => unlink(path.join(this.dir, id)).catch(() => {})));
    await this.cloud?.remove(ids.map((id) => `images/${id}`)).catch((error: Error) => console.error(error.message));
  }
}
