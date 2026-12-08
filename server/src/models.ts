import {
  customModel, fromMistralList, fromOpenRouterList, groupModels, modelKey,
  type MistralListEntry, type OpenRouterListEntry,
} from './catalog.ts';
import type { Config } from './config.ts';
import type { Store } from './store.ts';
import { ROUTES, type Model, type ModelGroup, type Route } from './types.ts';

const CACHE_MS = 60 * 60 * 1000;
const PREFERRED = [
  'mistral:mistral-small-latest',
  'openrouter:anthropic/claude-haiku-5.5',
  'openrouter:openai/gpt-6-luna',
  'openrouter:google/gemini-2.5-flash-lite',
];

export interface Catalog {
  groups: ModelGroup[];
  selected: string | null;
  errors: Partial<Record<Route, string>>;
}

export class Models {
  private cache = new Map<Route, { at: number; models: Model[] }>();
  private errors: Partial<Record<Route, string>> = {};

  private readonly config: Config;
  private readonly store: Store;

  constructor(config: Config, store: Store) {
    this.config = config;
    this.store = store;
  }

  invalidate(route?: Route): void {
    for (const r of route ? [route] : ROUTES) {
      this.cache.delete(r);
      delete this.errors[r];
    }
  }

  private async fetchRoute(route: Route, apiKey: string): Promise<Model[]> {
    const base = route === 'mistral' ? this.config.mistralBaseUrl : this.config.openrouterBaseUrl;
    const response = await fetch(`${base}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(response.status === 401 ? 'key rejected' : `HTTP ${response.status}`);
    const body = (await response.json()) as { data?: unknown[] };
    if (!Array.isArray(body.data)) throw new Error('unexpected response');
    return route === 'mistral'
      ? fromMistralList(body.data as MistralListEntry[])
      : fromOpenRouterList(body.data as OpenRouterListEntry[]);
  }

  /** Models for every route that has a key. A failed refresh keeps the last good list. */
  async all(refresh = false): Promise<Model[]> {
    const lists = await Promise.all(
      ROUTES.map(async (route) => {
        const apiKey = this.store.getKey(route);
        if (!apiKey) return [];
        const cached = this.cache.get(route);
        if (cached && !refresh && Date.now() - cached.at < CACHE_MS) return cached.models;
        try {
          const models = await this.fetchRoute(route, apiKey);
          this.cache.set(route, { at: Date.now(), models });
          delete this.errors[route];
          return models;
        } catch (error) {
          this.errors[route] = `Couldn't load the model list (${error instanceof Error ? error.message : 'network error'}).`;
          return cached?.models ?? [];
        }
      }),
    );
    const models = lists.flat();
    for (const custom of this.customList()) {
      if (!this.store.getKey(custom.route)) continue;
      if (!models.some((m) => m.key === modelKey(custom.route, custom.id))) models.push(customModel(custom.route, custom.id));
    }
    return models;
  }

  customList(): { route: Route; id: string }[] {
    return this.store.getSetting<{ route: Route; id: string }[]>('customModels', []);
  }

  /** The chosen model, or a sensible default if the choice is gone. */
  async selected(): Promise<Model | null> {
    const models = await this.all();
    const wanted = this.store.getSetting<string | null>('selectedModel', null);
    for (const key of [wanted, ...PREFERRED]) {
      const found = models.find((m) => m.key === key);
      if (found) return found;
    }
    return models.find((m) => m.tools && m.vision) ?? models[0] ?? null;
  }

  async catalog(refresh = false): Promise<Catalog> {
    const models = await this.all(refresh);
    const selected = await this.selected();
    return { groups: groupModels(models), selected: selected?.key ?? null, errors: this.errors };
  }

  /** Checks a key before saving it. */
  async verifyKey(route: Route, apiKey: string): Promise<'ok' | 'rejected' | 'unreachable'> {
    const url = route === 'mistral' ? `${this.config.mistralBaseUrl}/models` : `${this.config.openrouterBaseUrl}/key`;
    try {
      const response = await fetch(url, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
      if (response.status === 401 || response.status === 403) return 'rejected';
      return response.ok ? 'ok' : 'unreachable';
    } catch {
      return 'unreachable';
    }
  }
}
