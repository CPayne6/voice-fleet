const sampleRate = 16000;
const previewSamples = sampleRate * 0.15;
const defaultQuietMs = 500;

export function speechQuietMs(value: string | undefined): number {
  if (!/^\d{3,4}$/.test(value ?? '')) return defaultQuietMs;
  const setting = Number(value);
  return setting >= 300 && setting <= 1500 ? setting : defaultQuietMs;
}

export class Segmenter {
  private lead: Int16Array;
  private cursor = 0;
  private samples: number[] = [];
  private silence = 0;
  private overflow = false;
  private readonly endSamples: number;
  private readonly limit: number;

  constructor(private readonly manual = false,
    private readonly preview?: (audio: Int16Array | null) => void, quietMs = defaultQuietMs) {
    this.lead = new Int16Array(manual ? 16000 : 3200);
    this.endSamples = sampleRate * quietMs / 1000;
    this.limit = sampleRate * (manual ? 60 : 10) + this.lead.length;
  }

  push(frame: Int16Array): Int16Array | null {
    if (!frame.length || (this.manual && this.overflow)) return null;
    let energy = 0;
    for (const sample of frame) energy += sample * sample;
    const loud = Math.sqrt(energy / frame.length) >= (this.manual ? 150 : 500);
    if (this.overflow) return this.discard(frame.length, loud);

    if (!this.samples.length && !loud) {
      for (const value of frame) {
        this.lead[this.cursor] = value;
        this.cursor = (this.cursor+1)%this.lead.length;
      }
      return null;
    }
    if (!this.samples.length) {
      this.samples.push(...this.lead.subarray(this.cursor), ...this.lead.subarray(0,this.cursor));
      this.lead.fill(0);
      this.cursor = 0;
    }
    if (this.samples.length + frame.length > this.limit) {
      this.samples = [];
      this.overflow = true;
      if (!this.manual) this.preview?.(null);
      return this.manual ? null : this.discard(frame.length, loud);
    }
    for (const sample of frame) this.samples.push(sample);
    if (this.manual) return null;

    const previous = this.silence;
    this.silence = loud ? 0 : this.silence + frame.length;
    if (loud && previous >= previewSamples) this.preview?.(null);
    if (previous < previewSamples && this.silence >= previewSamples && this.silence < this.endSamples) {
      this.preview?.(Int16Array.from(this.samples));
    }
    return this.silence >= this.endSamples ? this.commit() : null;
  }

  private discard(length: number, loud: boolean): Int16Array | null {
    this.silence = loud ? 0 : this.silence + length;
    if (this.silence < this.endSamples) return null;
    this.overflow = false;
    this.silence = 0;
    return new Int16Array(0);
  }

  commit(): Int16Array | null {
    if (this.overflow) {
      // An explicit send cannot release the remaining audio of an overlong automatic turn.
      if (!this.manual) return null;
      this.overflow = false;
      return new Int16Array(0);
    }
    if (!this.samples.length) { if(this.manual){this.lead.fill(0);this.cursor=0;} return null; }
    const out = Int16Array.from(this.samples);
    this.samples = [];
    this.silence = 0;
    return out;
  }
}

/** The live room only buffers audio. A Send packet is the sole consumer. */
export class ManualTurn {
  private samples = new Segmenter(true);
  private lifetime = new AbortController();
  private closed = false;
  private lastSequence = 0;
  lastResult: 'empty' | 'duplicate' | 'audio' = 'empty';

  get signal(): AbortSignal { return this.lifetime.signal; }

  push(frame: Int16Array): void {
    if (!this.closed) this.samples.push(frame);
  }

  commit(sequence?: number): Int16Array | null {
    if (this.closed) return null;
    if (sequence !== undefined) {
      if (!Number.isSafeInteger(sequence) || sequence <= this.lastSequence) {this.lastResult='duplicate';return null;}
      this.lastSequence = sequence;
    }
    const audio=this.samples.commit();this.lastResult=audio?'audio':'empty';return audio;
  }

  reset(): void {
    this.lifetime.abort();
    this.samples = new Segmenter(true);
    if (!this.closed) this.lifetime = new AbortController();
  }

  close(): void {
    this.closed = true;
    this.reset();
  }
}

type Inference = (audio: Int16Array, signal: AbortSignal) => Promise<string>;

export class TurnTranscription {
  private readonly stopped = new AbortController();
  private draft?: { controller: AbortController; text: Promise<string | null> };

  constructor(private readonly infer: Inference = (audio, signal) => transcribe(audio, fetch, 30000, signal)) {}

  preview(audio: Int16Array | null): void {
    this.draft?.controller.abort();
    this.draft = undefined;
    if (!audio || this.stopped.signal.aborted) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, this.stopped.signal]);
    const text = this.infer(audio, signal).then(value => signal.aborted ? null : value, () => null);
    this.draft = { controller, text };
  }

  // Capture the candidate only for a committed turn. Later previews belong to another turn.
  commit(audio: Int16Array): () => Promise<string> {
    const candidate = this.draft;
    this.draft = undefined;
    return async () => {
      this.stopped.signal.throwIfAborted();
      const text = await candidate?.text;
      this.stopped.signal.throwIfAborted();
      const result = text ?? await this.infer(audio, this.stopped.signal);
      this.stopped.signal.throwIfAborted();
      return result;
    };
  }

  close(): void {
    this.stopped.abort();
    this.draft = undefined;
  }
}

export async function transcribe(samples: Int16Array, fetcher: typeof fetch = fetch, timeoutMs = 30000, caller?: AbortSignal): Promise<string> {
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  signal.throwIfAborted();
  const wav = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(wav.buffer);
  const write = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i); };
  write(0, 'RIFF'); view.setUint32(4, wav.length - 8, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  const form = new FormData(); form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav'); form.append('response_format', 'json');
  const response = await fetcher('http://127.0.0.1:8080/inference', { method: 'POST', body: form, signal });
  if (!response.ok) throw Error('Local transcription failed');
  const result = await response.json() as { text?: unknown };
  if (typeof result.text !== 'string' || result.text.length > 2200) throw Error('Invalid transcription');
  return result.text;
}
