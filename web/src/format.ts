import type { Model, Repeat, Task } from './types.ts';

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

/** Like dayName, but a bare weekday never means a day that has already gone by. */
function dueDay(date: Date): string {
  const days = daysFromNow(date);
  return days < -1 && days > -7 ? `${-days} days ago` : dayName(date);
}

export const dueLabel = (due: string): string =>
  DATE_ONLY.test(due) ? dueDay(dueDate(due)) : `${dueDay(dueDate(due))} at ${clock(dueDate(due))}`;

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

export const HEAT_LEVELS = ['Uncooked', 'Warming up', 'Kinda cooked', 'Cooked', 'Burnt'] as const;

export interface Heat {
  /** 0 is nothing pressing, 4 is on fire. */
  level: 0 | 1 | 2 | 3 | 4;
  name: (typeof HEAT_LEVELS)[number];
  detail: string;
}

/** How cooked you are: late things weigh most, then today, then tomorrow. */
export function heat(tasks: Task[]): Heat {
  const { overdue, today, later } = sortTasks(tasks);
  const tomorrow = later.filter((t) => daysFromNow(dueDate(t.due!)) === 1);
  const score = overdue.length * 3 + today.length * 2 + tomorrow.length;
  const level = score === 0 ? 0 : score < 3 ? 1 : score < 6 ? 2 : score < 10 ? 3 : 4;
  const parts = [
    overdue.length && `${overdue.length} overdue`,
    today.length && `${today.length} due today`,
    tomorrow.length && `${tomorrow.length} due tomorrow`,
  ].filter(Boolean);
  const next = later[0];
  const detail = parts.length ? parts.join(', ') : next ? `Next: ${next.title}, ${dayName(dueDate(next.due!))}` : 'Nothing due';
  return { level, name: HEAT_LEVELS[level], detail };
}

/** Tasks finished since midnight. */
export const doneToday = (tasks: Task[]): number =>
  tasks.filter((t) => t.done && t.doneAt !== null && daysFromNow(new Date(t.doneAt)) === 0).length;

export const REPEAT_NAMES: Record<Repeat, string> = {
  '': 'Does not repeat', daily: 'Every day', weekdays: 'Every weekday', weekly: 'Every week', monthly: 'Every month',
};

/** 04:09, or 1:04:09 for long ones. */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, '0');
  return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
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
