const previewSamples = 16000 * 0.15;
const endSamples = 16000 * 0.5;
export class Segmenter {
  private lead = new Int16Array(3200);
  private cursor = 0;
  private samples: number[] = [];
  private silence = 0;
  private overflow = false;
  constructor(private readonly manual = false,
    private readonly preview?: (audio: Int16Array | null) => void) {}
  push(frame: Int16Array): Int16Array | null {
    if (this.overflow) return null;
    let energy = 0;
    for (const sample of frame) energy += sample * sample;
    const loud = frame.length > 0 && Math.sqrt(energy / frame.length) >= 500;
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
    const limit = (this.manual ? 16000 * 60 : 16000 * 10) + this.lead.length;
    if (this.manual && this.samples.length + frame.length > limit) {
      this.samples = [];
      this.overflow = true;
      return null;
    }
    for (const sample of frame) { if (this.samples.length < limit) this.samples.push(sample); }
    if (this.manual) return null;
    const previous = this.silence;
    this.silence = loud ? 0 : this.silence + frame.length;
    // Speculate only on transcription. A fresh syllable cancels the candidate.
    if (loud && previous >= previewSamples) this.preview?.(null);
    if (previous < previewSamples && this.silence >= previewSamples && this.silence < endSamples)
      this.preview?.(Int16Array.from(this.samples));
    if (this.silence < endSamples && this.samples.length < limit) return null;
    return this.commit();
  }
  commit(): Int16Array | null {
    if (this.overflow) { this.overflow = false; return new Int16Array(0); }
    if (!this.samples.length) return null;
    const out = Int16Array.from(this.samples);
    this.samples = []; this.silence = 0;
    return out;
  }
}

export async function transcribe(samples: Int16Array, fetcher: typeof fetch = fetch, timeoutMs = 30000): Promise<string> {
  const wav = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(wav.buffer);
  const write = (offset: number, text: string) => { for (let i = 0; i < text.length; i++) wav[offset + i] = text.charCodeAt(i); };
  write(0, 'RIFF'); view.setUint32(4, wav.length - 8, true); write(8, 'WAVEfmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true); view.setUint32(28, 32000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((sample, i) => view.setInt16(44 + i * 2, sample, true));
  const form = new FormData(); form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav'); form.append('response_format', 'json');
  const response = await fetcher('http://127.0.0.1:8080/inference', { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw Error('Local transcription failed');
  const result = await response.json() as { text?: unknown };
  if (typeof result.text !== 'string' || result.text.length > 2200) throw Error('Invalid transcription');
  return result.text;
}
