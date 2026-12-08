export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const UNPAIRED_EVENT = 'lyra:unpaired';

export async function api<T = unknown>(method: string, url: string, body?: unknown): Promise<T> {
  const isFile = body instanceof Blob;
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'content-type': isFile ? body.type : 'application/json' },
      body: body === undefined ? undefined : isFile ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach your server. Check your connection.");
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event(UNPAIRED_EVENT));
    throw new ApiError(response.status, data?.error ?? `That didn't work (${response.status}).`);
  }
  return data as T;
}

export const errorText = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'Something went wrong. Try again.';
