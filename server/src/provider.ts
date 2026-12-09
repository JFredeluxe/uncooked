import type { Route } from './types.ts';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ContentPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ContentPart[] }
  | { role: 'assistant'; content: string; tool_calls?: ToolCall[]; reasoning_details?: unknown[] }
  | { role: 'tool'; tool_call_id: string; name?: string; content: string };

export interface Completion {
  text: string;
  toolCalls: ToolCall[];
  /** Some models need these echoed back after a tool call (OpenRouter only). */
  reasoningDetails: unknown[];
  usage: { input: number; output: number; cost: number | null } | null;
}

export class ProviderError extends Error {}

const LABEL: Record<Route, string> = { mistral: 'Mistral', openrouter: 'OpenRouter' };
const IDLE_MS = 90_000;

export function explain(route: Route, status: number, body: string): string {
  const who = LABEL[route];
  if (status === 401 || status === 403) return `${who} rejected your key. Check it under You, then Setup.`;
  if (status === 402) return `${who} says you're out of credits.`;
  if (status === 429) return `${who} is rate limiting you. Give it a sec and retry.`;
  if (status >= 500) return `${who} is having problems right now (${status}). Try again.`;
  let detail = body;
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string }; message?: unknown };
    detail = parsed.error?.message ?? (typeof parsed.message === 'string' ? parsed.message : JSON.stringify(parsed.message ?? parsed));
  } catch {
    // not JSON, show it as is
  }
  return `${who} couldn't run that (${status}): ${detail.slice(0, 200)}`;
}

/** Content can be a string, or a list of typed chunks for reasoning models. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c: { type?: string; text?: unknown }) => (c?.type === 'text' && typeof c.text === 'string' ? c.text : ''))
    .join('');
}

export async function streamCompletion(options: {
  route: Route;
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  tools?: unknown[];
  signal: AbortSignal;
  onText: (delta: string) => void;
}): Promise<Completion> {
  const { route, baseUrl, apiKey, model, messages, tools, signal, onText } = options;
  const idle = new AbortController();
  let timer = setTimeout(() => idle.abort(), IDLE_MS);
  const touch = () => {
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(), IDLE_MS);
  };

  try {
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        ...(route === 'openrouter' ? { 'x-title': 'Uncooked' } : {}),
      },
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        ...(tools?.length ? { tools } : {}),
        ...(route === 'openrouter' ? { usage: { include: true } } : {}),
      }),
      signal: AbortSignal.any([signal, idle.signal]),
    });

    if (!response.ok || !response.body) {
      throw new ProviderError(explain(route, response.status, await response.text().catch(() => '')));
    }

    const result: Completion = { text: '', toolCalls: [], reasoningDetails: [], usage: null };
    const calls: ToolCall[] = [];

    const handle = (line: string) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') return;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        return;
      }
      if (chunk.error) throw new ProviderError(`${LABEL[route]} stopped mid-reply: ${String(chunk.error.message ?? 'unknown error').slice(0, 200)}`);
      if (chunk.usage) {
        result.usage = {
          input: chunk.usage.prompt_tokens ?? 0,
          output: chunk.usage.completion_tokens ?? 0,
          cost: typeof chunk.usage.cost === 'number' ? chunk.usage.cost : null,
        };
      }
      const delta = chunk.choices?.[0]?.delta;
      if (!delta) return;
      const text = textOf(delta.content);
      if (text) {
        result.text += text;
        onText(text);
      }
      if (Array.isArray(delta.reasoning_details)) result.reasoningDetails.push(...delta.reasoning_details);
      for (const [position, part] of (delta.tool_calls ?? []).entries()) {
        const index: number = part.index ?? position;
        const call = (calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name = part.function.name;
        const args = part.function?.arguments;
        if (args) call.function.arguments += typeof args === 'string' ? args : JSON.stringify(args);
      }
    };

    const decoder = new TextDecoder();
    let buffer = '';
    for await (const bytes of response.body) {
      touch();
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      lines.forEach(handle);
    }
    handle(buffer);

    result.toolCalls = calls.filter((c) => c?.function.name);
    return result;
  } catch (error) {
    if (signal.aborted || error instanceof ProviderError) throw error;
    if (idle.signal.aborted) throw new ProviderError(`${LABEL[route]} went quiet for too long. Try again.`);
    throw new ProviderError(`Couldn't reach ${LABEL[route]}. Check the server's internet connection.`);
  } finally {
    clearTimeout(timer);
  }
}
