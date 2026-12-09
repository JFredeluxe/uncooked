import type { GroupName, Model, ModelGroup, Route } from './types.ts';

/**
 * Mistral's model list does not include prices, so they live here.
 * Source: https://mistral.ai/cloud/inference/ (checked 2026-12-08).
 * Update this table when Mistral changes its prices or lineup.
 */
export const MISTRAL_PRICES: {
  ids: string[]; name: string; group: GroupName; input: number; output: number;
}[] = [
  { ids: ['ministral-3b-latest', 'ministral-3b-2512'], name: 'Ministral 3 3B', group: 'Mistral', input: 0.1, output: 0.1 },
  { ids: ['ministral-8b-latest', 'ministral-8b-2512'], name: 'Ministral 3 8B', group: 'Mistral', input: 0.15, output: 0.15 },
  { ids: ['ministral-14b-latest', 'ministral-14b-2512'], name: 'Ministral 3 14B', group: 'Mistral', input: 0.2, output: 0.2 },
  { ids: ['mistral-small-latest', 'mistral-small-2603'], name: 'Mistral Small 4', group: 'Mistral', input: 0.15, output: 0.6 },
  { ids: ['mistral-large-4', 'mistral-large-4-0'], name: 'Mistral Large 4', group: 'Mistral', input: 0.7, output: 2.1 },
  { ids: ['mistral-medium-latest', 'mistral-medium-3-5'], name: 'Mistral Medium 3.5', group: 'Mistral', input: 1.5, output: 7.5 },
  { ids: ['zai-glm-5-3-flash'], name: 'GLM 5.3 Flash', group: 'GLM', input: 0.15, output: 0.5 },
  { ids: ['zai-glm-5-3'], name: 'GLM 5.3', group: 'GLM', input: 1.4, output: 4.4 },
  { ids: ['zai-glm-5-4'], name: 'GLM 5.4', group: 'GLM', input: 1.4, output: 4.4 },
  { ids: ['deepseek-v4-1-flash-1017', 'deepseek-v4-flash-1017'], name: 'DeepSeek V4.1 Flash', group: 'DeepSeek', input: 0.3, output: 1.2 },
];

const OPENROUTER_GROUPS: [prefix: string, group: GroupName][] = [
  ['z-ai/', 'GLM'],
  ['deepseek/', 'DeepSeek'],
  ['openai/', 'ChatGPT'],
  ['google/', 'Google'],
  ['anthropic/', 'Claude'],
];

/** A provider-reported window, or null. Never a guess. */
const windowSize = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;

export const modelKey = (route: Route, id: string): string => `${route}:${id}`;

export interface MistralListEntry {
  id: string;
  aliases?: string[];
  deprecation?: string | null;
  max_context_length?: number;
  capabilities?: { completion_chat?: boolean; function_calling?: boolean; vision?: boolean };
}

export function fromMistralList(entries: MistralListEntry[]): Model[] {
  const chat = entries.filter((e) => e.capabilities?.completion_chat);
  const covered = new Set<string>();
  const models: Model[] = [];

  const add = (entry: MistralListEntry, id: string, name: string, group: GroupName, input: number | null, output: number | null) => {
    models.push({
      key: modelKey('mistral', id), id, route: 'mistral', group, name, input, output,
      vision: entry.capabilities?.vision === true,
      tools: entry.capabilities?.function_calling === true,
      context: windowSize(entry.max_context_length),
    });
  };

  for (const price of MISTRAL_PRICES) {
    for (const id of price.ids) {
      const entry = chat.find((e) => e.id === id || e.aliases?.includes(id));
      if (!entry) continue;
      for (const known of [entry.id, ...(entry.aliases ?? [])]) covered.add(known);
      add(entry, id, price.name, price.group, price.input, price.output);
      break;
    }
  }

  // Newer models Mistral serves that the price table does not know about yet.
  for (const entry of chat) {
    const ids = [entry.id, ...(entry.aliases ?? [])];
    if (ids.some((id) => covered.has(id))) continue;
    if (/voxtral|ocr|embed|moderation/i.test(entry.id)) continue;
    const thirdParty = /^(zai-|deepseek-)/.test(entry.id);
    const latest = ids.find((id) => id.endsWith('-latest'));
    if (!thirdParty && !latest) continue;
    const id = latest ?? entry.id;
    for (const known of ids) covered.add(known);
    const group: GroupName = id.startsWith('zai-') ? 'GLM' : id.startsWith('deepseek-') ? 'DeepSeek' : 'Mistral';
    add(entry, id, id.replace(/-latest$/, ''), group, null, null);
  }

  return models;
}

export interface OpenRouterListEntry {
  id: string;
  name?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
  expiration_date?: string | null;
}

const perMillion = (value: string | undefined): number | null => {
  const n = Number(value);
  // OpenRouter uses negative numbers to mean "price varies".
  return value === undefined || !Number.isFinite(n) || n < 0 ? null : Number((n * 1_000_000).toFixed(6));
};

export function fromOpenRouterList(entries: OpenRouterListEntry[], now = new Date()): Model[] {
  const models: Model[] = [];
  for (const entry of entries) {
    const group = OPENROUTER_GROUPS.find(([prefix]) => entry.id.startsWith(prefix))?.[1];
    if (!group) continue;
    // Free tiers may log or train on prompts, and batch variants cannot chat live.
    if (/:(free|batch)$/.test(entry.id)) continue;
    const outputs = entry.architecture?.output_modalities ?? ['text'];
    if (outputs.length !== 1 || outputs[0] !== 'text') continue;
    if (entry.expiration_date && new Date(entry.expiration_date) < now) continue;
    models.push({
      key: modelKey('openrouter', entry.id),
      id: entry.id,
      route: 'openrouter',
      group,
      name: (entry.name ?? entry.id).replace(/^[^:]+:\s*/, ''),
      input: perMillion(entry.pricing?.prompt),
      output: perMillion(entry.pricing?.completion),
      vision: entry.architecture?.input_modalities?.includes('image') ?? false,
      tools: entry.supported_parameters?.includes('tools') ?? false,
      context: windowSize(entry.context_length),
    });
  }
  return models;
}

const cost = (m: Model): number => (m.input === null || m.output === null ? Number.POSITIVE_INFINITY : m.input + m.output);

const byCost = (a: Model, b: Model): number => {
  const [x, y] = [cost(a), cost(b)];
  return x === y ? a.name.localeCompare(b.name) : x < y ? -1 : 1;
};

/**
 * The ordering rule: anything served by Mistral (the Mistral key) lists first,
 * both across provider groups and inside each group. Then cheapest first.
 */
export function groupModels(models: Model[]): ModelGroup[] {
  const groups = new Map<GroupName, Model[]>();
  for (const model of models) {
    const list = groups.get(model.group) ?? [];
    list.push(model);
    groups.set(model.group, list);
  }

  const rank = (name: GroupName, list: Model[]) =>
    name === 'Mistral' ? 0 : name === 'Other' ? 3 : list.some((m) => m.route === 'mistral') ? 1 : 2;

  return [...groups.entries()]
    .map(([name, list]) => ({
      name,
      models: [
        ...list.filter((m) => m.route === 'mistral').sort(byCost),
        ...list.filter((m) => m.route !== 'mistral').sort(byCost),
      ],
    }))
    .sort((a, b) => {
      const ranks = rank(a.name, a.models) - rank(b.name, b.models);
      if (ranks !== 0) return ranks;
      // models[0] is the cheapest Mistral-served model if the group has one.
      const [x, y] = [cost(a.models[0]!), cost(b.models[0]!)];
      return x === y ? a.name.localeCompare(b.name) : x < y ? -1 : 1;
    });
}

export function customModel(route: Route, id: string): Model {
  const lower = id.toLowerCase();
  const group: GroupName =
    /glm/.test(lower) ? 'GLM'
      : /deepseek/.test(lower) ? 'DeepSeek'
        : /^openai\//.test(lower) ? 'ChatGPT'
          : /^google\//.test(lower) ? 'Google'
            : /^anthropic\//.test(lower) ? 'Claude'
              : route === 'mistral' ? 'Mistral' : 'Other';
  // We cannot know what a hand-typed model supports, so let the provider say no.
  return { key: modelKey(route, id), id, route, group, name: id, input: null, output: null, vision: true, tools: true, context: null, custom: true };
}
