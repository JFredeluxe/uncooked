// A stand-in for Mistral and OpenRouter, so tests never touch real accounts.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const GOOD_MISTRAL = 'mistral-test-key-1234';
export const GOOD_ROUTER = 'sk-or-test-key-5678';

export interface Seen {
  route: 'mistral' | 'openrouter';
  body: { model: string; messages: any[]; tools?: any[]; usage?: unknown };
}

const chat = (id: string, vision = true) => ({
  id, aliases: [], capabilities: { completion_chat: true, function_calling: true, vision },
});

export const MISTRAL_MODELS = [
  chat('mistral-small-latest'), chat('mistral-medium-latest'), chat('mistral-large-4'),
  chat('ministral-3b-latest', false), chat('zai-glm-5-3'), chat('zai-glm-5-3-flash'), chat('zai-glm-5-4'),
  chat('deepseek-v4-1-flash-1017'),
  { id: 'mistral-embed', capabilities: { completion_chat: false } },
];

const router = (id: string, name: string, input: number, output: number, image = true) => ({
  id, name, pricing: { prompt: String(input / 1e6), completion: String(output / 1e6) },
  architecture: { input_modalities: image ? ['text', 'image'] : ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools'],
});

export const ROUTER_MODELS = [
  router('z-ai/glm-5.4', 'Z.ai: GLM 5.4', 1.2, 4),
  router('z-ai/glm-5.3-flash', 'Z.ai: GLM 5.3 Flash', 0.04, 0.08),
  router('deepseek/deepseek-v4-flash', 'DeepSeek: DeepSeek V4 Flash', 0.09, 0.18, false),
  router('openai/gpt-6-luna', 'OpenAI: GPT-6 Luna', 0.1, 0.5),
  router('openai/gpt-6.2-sol', 'OpenAI: GPT-6.2 Sol', 2, 10),
  router('google/gemini-4-neon', 'Google: Gemini 4 Neon', 3, 15),
  router('anthropic/claude-haiku-5.5', 'Anthropic: Claude Haiku 5.5', 0.1, 0.5),
  router('anthropic/claude-sonnet-5.5', 'Anthropic: Claude Sonnet 5.5', 2, 10),
  router('anthropic/claude-sonnet-5.5:batch', 'Anthropic: Claude Sonnet 5.5 (batch)', 1, 5),
];

const readBody = async (request: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
};

const json = (response: ServerResponse, status: number, value: unknown) => {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
};

const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : ((content as any[]) ?? []).map((p) => p.text ?? '').join(' ');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function startFakeProvider(options: { reply?: (text: string) => string | null; chunkDelay?: number } = {}) {
  const seen: Seen[] = [];

  const server = createServer(async (request, response) => {
    const url = request.url ?? '';
    const route = url.startsWith('/mistral') ? 'mistral' : 'openrouter';
    const good = route === 'mistral' ? GOOD_MISTRAL : GOOD_ROUTER;
    if (request.headers.authorization !== `Bearer ${good}`) return json(response, 401, { message: 'Unauthorized' });

    if (url.endsWith('/models')) return json(response, 200, { data: route === 'mistral' ? MISTRAL_MODELS : ROUTER_MODELS });
    if (url.endsWith('/key')) return json(response, 200, { data: {} });
    if (!url.endsWith('/chat/completions')) return json(response, 404, { message: 'nope' });

    const body = await readBody(request);
    seen.push({ route, body });

    const last = body.messages.at(-1);
    const user = body.messages.findLast((m: any) => m.role === 'user');
    const text = textOf(user?.content);
    const photos = Array.isArray(user?.content) ? user.content.filter((p: any) => p.type === 'image_url').length : 0;

    if (last.role === 'assistant') return json(response, 400, { message: "Unexpected role 'assistant' for last message" });
    if (text.includes('explode')) return json(response, 500, { message: 'boom' });

    response.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (value: unknown) => response.write(`data: ${JSON.stringify(value)}\n\n`);
    const delta = (d: unknown) => send({ choices: [{ index: 0, delta: d }] });
    const done = () => {
      send({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500 } });
      response.end('data: [DONE]\n\n');
    };

    const wantsTask = /remind me|add|syllabus/i.test(text) && body.tools;
    if (wantsTask && last.role !== 'tool') {
      const titles = /syllabus/i.test(text) ? ['Econ quiz', 'Bio lab report'] : [text.replace(/.*(remind me to|add)\s*/i, '') || 'Something'];
      const due = new Date(Date.now() + 36 * 3600 * 1000).toISOString();
      titles.forEach((title, index) => {
        const args = JSON.stringify({ title, due });
        // Split the arguments the way real streams do.
        delta({ tool_calls: [{ index, id: `call0000${index}`, type: 'function', function: { name: 'add_task', arguments: args.slice(0, 10) } }] });
        delta({ tool_calls: [{ index, function: { arguments: args.slice(10) } }] });
      });
      return done();
    }

    const answer =
      options.reply?.(text) ??
      (last.role === 'tool' ? 'done, added it to your list' : photos ? `i can see ${photos} photo(s)` : `you said: ${text}`);
    const slow = text.includes('slow');
    for (const word of answer.split(/(?<= )/)) {
      if (response.destroyed) return;
      delta({ content: word });
      await sleep(slow ? 250 : (options.chunkDelay ?? 1));
    }
    done();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    seen,
    mistralBaseUrl: `${base}/mistral`,
    openrouterBaseUrl: `${base}/openrouter`,
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
