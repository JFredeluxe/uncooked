// Everything that makes or records sound.
let context: AudioContext | null = null;
let workletReady: Promise<void> | null = null;

const audio = () => (context ??= new AudioContext());

/** Browsers keep audio off until a tap. Returns whether sound can play now. */
export async function unlockAudio(): Promise<boolean> {
  const ctx = audio();
  // resume() can hang forever while blocked, so don't wait on it for long.
  await Promise.race([ctx.resume().catch(() => {}), new Promise((done) => setTimeout(done, 300))]);
  return ctx.state === 'running';
}

const SAMPLE_RATE = 16_000;
const START_MS = 120;
const NOISE_WINDOW_MS = 3000;
const END_SILENCE_MS = 1100;
const MAX_UTTERANCE_MS = 45_000;
const PRE_ROLL_MS = 400;

function toWav(chunks: Float32Array[], inputRate: number): Blob {
  const length = chunks.reduce((sum, c) => sum + c.length, 0);
  const input = new Float32Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    input.set(chunk, offset);
    offset += chunk.length;
  }
  const ratio = inputRate / SAMPLE_RATE;
  const samples = Math.floor(length / ratio);
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    // Average the input samples that land in this output sample.
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j] ?? 0;
    const value = Math.max(-1, Math.min(1, sum / (to - from)));
    view.setInt16(44 + i * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return new Blob([view.buffer], { type: 'audio/wav' });
}

/** The microphone, with "wait until they finish a sentence" built in. */
export class Mic {
  muted = false;
  onLevel: (level: number) => void = () => {};
  private frame: ((samples: Float32Array) => void) | null = null;
  /** Loudness of the last few seconds. The quietest of them is the room's noise. */
  private recent: number[] = [];
  private readonly stream: MediaStream;
  private readonly nodes: AudioNode[];
  private force: (() => void) | null = null;

  private constructor(stream: MediaStream, source: MediaStreamAudioSourceNode, worklet: AudioWorkletNode) {
    this.stream = stream;
    this.nodes = [source, worklet];
    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => this.frame?.(event.data);
  }

  static async open(): Promise<Mic> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Calls need the app to be opened over https.');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch {
      throw new Error("Lyra can't hear you. Allow the microphone for this app, then call again.");
    }
    const ctx = audio();
    workletReady ??= ctx.audioWorklet.addModule('/mic-worklet.js').catch((error: unknown) => {
      workletReady = null; // try again on the next call
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    });
    await workletReady;
    const source = ctx.createMediaStreamSource(stream);
    const worklet = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 });
    source.connect(worklet);
    return new Mic(stream, source, worklet);
  }

  /** Resolves with a recording once they stop talking, or null if the call ends first. */
  listen(signal: AbortSignal): Promise<Blob | null> {
    const rate = audio().sampleRate;
    return new Promise((resolve) => {
      let chunks: Float32Array[] = [];
      let speaking = false;
      let loud = 0;
      let quiet = 0;
      let total = 0;
      const finish = (result: Blob | null) => {
        this.frame = null;
        this.force = null;
        this.onLevel(0);
        signal.removeEventListener('abort', abort);
        resolve(result);
      };
      const abort = () => finish(null);
      if (signal.aborted) return resolve(null);
      signal.addEventListener('abort', abort);
      this.force = () => speaking && finish(toWav(chunks, rate));

      this.frame = (samples) => {
        const ms = (samples.length / rate) * 1000;
        let energy = 0;
        for (const s of samples) energy += s * s;
        const level = this.muted ? 0 : Math.sqrt(energy / samples.length);
        this.onLevel(level);
        // Speech has gaps and a fan doesn't, so a steady noise raises the bar by itself.
        const window = Math.ceil(NOISE_WINDOW_MS / ms);
        this.recent.push(level);
        if (this.recent.length > window) this.recent.shift();
        const noise = this.recent.length >= window / 2 ? Math.min(...this.recent) : 0.004;
        const threshold = Math.max(0.015, noise * 3);
        chunks.push(this.muted ? new Float32Array(samples.length) : samples);

        if (!speaking) {
          loud = level >= threshold ? loud + ms : 0;
          speaking = loud >= START_MS;
          const keep = Math.ceil(PRE_ROLL_MS / ms);
          if (!speaking && chunks.length > keep) chunks = chunks.slice(-keep);
          return;
        }
        total += ms;
        quiet = level < threshold ? quiet + ms : 0;
        if (quiet >= END_SILENCE_MS || total >= MAX_UTTERANCE_MS) finish(toWav(chunks, rate));
      };
    });
  }

  /** Records everything until the signal aborts, for voice notes. */
  record(stop: AbortSignal, maxMs = 120_000): Promise<Blob> {
    const rate = audio().sampleRate;
    return new Promise((resolve) => {
      const chunks: Float32Array[] = [];
      let total = 0;
      const finish = () => {
        this.frame = null;
        this.onLevel(0);
        stop.removeEventListener('abort', finish);
        resolve(toWav(chunks, rate));
      };
      if (stop.aborted) return finish();
      stop.addEventListener('abort', finish);
      this.frame = (samples) => {
        chunks.push(samples);
        let energy = 0;
        for (const s of samples) energy += s * s;
        this.onLevel(Math.sqrt(energy / samples.length));
        total += (samples.length / rate) * 1000;
        if (total >= maxMs) finish();
      };
    });
  }

  /** Sends what has been said so far without waiting for silence. */
  sendNow(): void {
    this.force?.();
  }

  close(): void {
    this.frame = null;
    this.nodes.forEach((node) => node.disconnect());
    this.stream.getTracks().forEach((track) => track.stop());
  }
}

/** Plays one clip of speech and resolves when it ends or the call does. */
export async function play(data: ArrayBuffer, signal: AbortSignal): Promise<void> {
  const ctx = audio();
  const buffer = await ctx.decodeAudioData(data);
  if (signal.aborted) return;
  await new Promise<void>((resolve) => {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    const stop = () => source.stop();
    signal.addEventListener('abort', stop);
    source.onended = () => {
      signal.removeEventListener('abort', stop);
      resolve();
    };
    source.start();
  });
}

/** A soft two-note ring that repeats until the returned function is called. */
export function startRinging(): () => void {
  const ctx = audio();
  void unlockAudio();
  const output = ctx.createGain();
  output.connect(ctx.destination);
  const note = (frequency: number, at: number, length: number) => {
    const tone = ctx.createOscillator();
    const volume = ctx.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.18, at + 0.03);
    volume.gain.exponentialRampToValueAtTime(0.001, at + length);
    tone.connect(volume).connect(output);
    tone.start(at);
    tone.stop(at + length);
  };
  const burst = () => {
    if (ctx.state === 'running') {
      for (const offset of [0, 0.5]) {
        note(659.25, ctx.currentTime + offset, 0.35);
        note(987.77, ctx.currentTime + offset + 0.17, 0.4);
      }
    }
    // Phones only allow this after the app has been touched; it is a bonus.
    navigator.vibrate?.([500, 250, 500]);
  };
  burst();
  const timer = window.setInterval(burst, 2200);
  return () => {
    window.clearInterval(timer);
    navigator.vibrate?.(0);
    output.disconnect();
  };
}
