import { describe, expect, it } from 'vitest';
import { fromMistralList, fromOpenRouterList, groupModels } from '../src/catalog.ts';
import { MISTRAL_MODELS, ROUTER_MODELS } from './fake-provider.ts';

const all = () => [...fromMistralList(MISTRAL_MODELS), ...fromOpenRouterList(ROUTER_MODELS)];

describe('model ordering', () => {
  const groups = groupModels(all());
  const group = (name: string) => groups.find((g) => g.name === name)!;

  it('puts Mistral first, then groups Mistral also serves, then the rest', () => {
    expect(groups.map((g) => g.name)).toEqual(['Mistral', 'GLM', 'DeepSeek', 'ChatGPT', 'Claude', 'Google']);
  });

  it('lists Mistral-key models above OpenRouter ones even when they cost more', () => {
    expect(group('GLM').models.map((m) => m.key)).toEqual([
      'mistral:zai-glm-5-3-flash', 'mistral:zai-glm-5-3', 'mistral:zai-glm-5-4',
      'openrouter:z-ai/glm-5.3-flash', 'openrouter:z-ai/glm-5.4',
    ]);
    expect(group('DeepSeek').models[0]!.route).toBe('mistral');
  });

  it('sorts cheapest first', () => {
    expect(group('Mistral').models.map((m) => m.name)).toEqual([
      'Ministral 3 3B', 'Mistral Small 4', 'Mistral Large 4', 'Mistral Medium 3.5',
    ]);
    expect(group('Claude').models.map((m) => m.name)).toEqual(['Claude Haiku 5.5', 'Claude Sonnet 5.5']);
  });

  it('keeps unpriced models at the end of their route', () => {
    const extra = fromMistralList([
      ...MISTRAL_MODELS,
      { id: 'zai-glm-6', capabilities: { completion_chat: true, function_calling: true } },
    ]);
    const glm = groupModels(extra).find((g) => g.name === 'GLM')!;
    expect(glm.models.at(-1)!.id).toBe('zai-glm-6');
    expect(glm.models.at(-1)!.input).toBeNull();
  });
});

describe('model filtering', () => {
  it('skips batch, free, expired, image-output and other-maker models', () => {
    const base = ROUTER_MODELS[3]!;
    const models = fromOpenRouterList([
      base,
      { ...base, id: 'openai/x:free' },
      { ...base, id: 'openai/x:batch' },
      { ...base, id: 'openai/old', expiration_date: '2020-01-01' },
      { ...base, id: 'openai/painter', architecture: { output_modalities: ['image', 'text'] } },
      { ...base, id: 'someoneelse/model' },
      { ...base, id: '~openai/gpt-latest' },
    ]);
    expect(models.map((m) => m.id)).toEqual(['openai/gpt-6-luna']);
  });

  it('treats a negative price as unknown', () => {
    const [model] = fromOpenRouterList([{ ...ROUTER_MODELS[0]!, pricing: { prompt: '-1', completion: '-1' } }]);
    expect(model!.input).toBeNull();
  });

  it('ignores non-chat Mistral models and finds models by alias', () => {
    const models = fromMistralList([
      { id: 'mistral-small-2603', aliases: ['mistral-small-latest'], capabilities: { completion_chat: true, vision: true } },
      { id: 'mistral-embed', capabilities: { completion_chat: false } },
    ]);
    expect(models.map((m) => [m.id, m.name])).toEqual([['mistral-small-latest', 'Mistral Small 4']]);
  });
});
