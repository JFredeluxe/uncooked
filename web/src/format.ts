import type { Model, Task } from './types.ts';

/** Works on plain http too, where crypto.randomUUID is not available. */
export function uuid(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

export const clock = (at: number | Date): string =>
  new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Whole calendar days from today: -1 is yesterday, 1 is tomorrow. */
export const daysFromNow = (date: Date): number =>
  Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);

export function dayName(date: Date): string {
  const days = daysFromNow(date);
  if (days === 0) return 'Today';
  if (days === -1) return 'Yesterday';
  if (days === 1) return 'Tomorrow';
  if (Math.abs(days) < 7) return date.toLocaleDateString([], { weekday: 'long' });
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], {
    weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }),
  });
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A date with no time means "by the end of that day, wherever you are". */
export const dueDate = (due: string): Date => new Date(DATE_ONLY.test(due) ? `${due}T23:59:59` : due);

export const dueLabel = (due: string): string =>
  DATE_ONLY.test(due) ? dayName(dueDate(due)) : `${dayName(dueDate(due))} at ${clock(dueDate(due))}`;

/** Turns the add-task form's date and time into the format the server stores. */
export function toDue(date: string, time: string): string | null {
  if (!date) return null;
  if (!time) return date;
  const local = new Date(`${date}T${time}`);
  const offset = -local.getTimezoneOffset();
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${date}T${time}:00${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`;
}

export function sortTasks(tasks: Task[]) {
  const open = tasks.filter((t) => !t.done);
  const dated = open
    .filter((t) => t.due)
    .sort((a, b) => dueDate(a.due!).getTime() - dueDate(b.due!).getTime());
  const now = Date.now();
  const overdue = dated.filter((t) => dueDate(t.due!).getTime() < now);
  const upcoming = dated.filter((t) => dueDate(t.due!).getTime() >= now);
  return {
    overdue,
    today: upcoming.filter((t) => daysFromNow(dueDate(t.due!)) === 0),
    later: upcoming.filter((t) => daysFromNow(dueDate(t.due!)) > 0),
    someday: open.filter((t) => !t.due),
    done: tasks.filter((t) => t.done).sort((a, b) => b.createdAt - a.createdAt),
  };
}

export function howCooked(tasks: Task[]): string {
  const { overdue, today } = sortTasks(tasks);
  const heat = overdue.length * 2 + today.length;
  return heat === 0 ? 'Not cooked' : heat < 3 ? 'Kinda cooked' : 'Cooked';
}

/** Two decimals, plus a third only when it carries information. */
export const usd = (n: number): string => `$${n.toFixed(3).replace(/0$/, '')}`;

export const priceLabel = (model: Model): string =>
  model.input === null || model.output === null ? 'price unknown' : `${usd(model.input)} / ${usd(model.output)}`;

export function guessDeviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows PC';
  return 'My computer';
}

const MAX_EDGE = 1568;

/** Shrinks a photo before upload: faster to send, cheaper for the model to read. */
export async function shrinkPhoto(file: Blob): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d')!;
  context.fillStyle = '#fff'; // JPEG has no transparency
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('could not encode'))), 'image/jpeg', 0.85),
  );
}
