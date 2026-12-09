// Lyra's ears and mouth for calls. Mistral's Voxtral when there is a Mistral
// key, otherwise the matching OpenRouter audio endpoints.
import type { Config } from './config.ts';
import { explain, ProviderError } from './provider.ts';
import type { Store } from './store.ts';
import type { Route } from './types.ts';

const HEAR = { mistral: 'voxtral-mini-transcribe-3', openrouter: 'openai/whisper-large-v3' } as const;
const SPEAK = { mistral: 'voxtral-mini-tts-3-0', openrouter: 'mistralai/voxtral-mini-tts-2603' } as const;
const VOICE = 'gb_jane_neutral';

// Rough list prices, only used for the monthly spend estimate.
const USD_PER_MINUTE_HEARD = 0.0035;
const USD_PER_CHARACTER_SPOKEN = 16 / 1_000_000;

export const MAX_AUDIO_BYTES = 6 * 1024 * 1024; // about three minutes of 16 kHz mono
export const MAX_SPOKEN_CHARS = 1200;

/** Length of a PCM WAV file in seconds, or null if it isn't one. */
export function wavSeconds(data: Buffer): number | null {
  if (data.length < 44 || data.toString('latin1', 0, 4) !== 'RIFF' || data.toString('latin1', 8, 12) !== 'WAVE') return null;
  const bytesPerSecond = data.readUInt32LE(28);
  return bytesPerSecond > 0 ? (data.length - 44) / bytesPerSecond : null;
}

export class Voice {
  private readonly config: Config;
  private readonly store: Store;

  constructor(config: Config, store: Store) {
    this.config = config;
    this.store = store;
  }

  /** Which key calls run on, or null if there is no key at all. */
  route(): Route | null {
    const keys = this.store.keyStatus();
    return keys.mistral ? 'mistral' : keys.openrouter ? 'openrouter' : null;
  }

  private async post(path: string, route: Route, init: { body: string | FormData; headers?: Record<string, string> }): Promise<Response> {
    const base = route === 'mistral' ? this.config.mistralBaseUrl : this.config.openrouterBaseUrl;
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.store.getKey(route)}`, ...init.headers },
        body: init.body,
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ProviderError(`Couldn't reach ${route === 'mistral' ? 'Mistral' : 'OpenRouter'} for the call.`);
    }
    if (!response.ok) throw new ProviderError(explain(route, response.status, await response.text().catch(() => '')));
    return response;
  }

  private ready(): Route {
    const route = this.route();
    if (!route) throw new ProviderError('Add your Mistral or OpenRouter key under You, then Setup, before calling.');
    const cap = this.store.getSetting<number | null>('spendCap', null);
    if (cap !== null && this.store.spent() >= cap) {
      throw new ProviderError(`You hit your $${cap.toFixed(2)} monthly cap. Raise it under You, then Setup, to keep calling.`);
    }
    return route;
  }

  /** What was said in a WAV recording. Empty when it was only noise. */
  async hear(wav: Buffer, seconds: number): Promise<string> {
    const route = this.ready();
    let response: Response;
    if (route === 'mistral') {
      const form = new FormData();
      form.set('model', HEAR.mistral);
      form.set('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
      response = await this.post('/audio/transcriptions', route, { body: form });
    } else {
      response = await this.post('/audio/transcriptions', route, {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: HEAR.openrouter, input_audio: { data: wav.toString('base64'), format: 'wav' } }),
      });
    }
    this.store.addSpend((seconds / 60) * USD_PER_MINUTE_HEARD);
    const result = (await response.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof result?.text !== 'string') throw new ProviderError('The transcription came back empty. Try again.');
    return result.text.trim();
  }

  /** MP3 audio of Lyra saying the text. */
  async say(text: string): Promise<Buffer> {
    const route = this.ready();
    const response = await this.post('/audio/speech', route, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: SPEAK[route],
        input: text,
        response_format: 'mp3',
        ...(route === 'mistral' ? { voice_id: VOICE } : { voice: VOICE }),
      }),
    });
    this.store.addSpend(text.length * USD_PER_CHARACTER_SPOKEN);
    // Mistral wraps the audio in JSON, OpenRouter sends the bytes.
    if (route === 'openrouter') return Buffer.from(await response.arrayBuffer());
    const result = (await response.json().catch(() => null)) as { audio_data?: unknown } | null;
    if (typeof result?.audio_data !== 'string') throw new ProviderError('Mistral sent no audio back. Try again.');
    return Buffer.from(result.audio_data, 'base64');
  }
}
