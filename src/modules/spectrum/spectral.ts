import { fft } from '../../core/analysis/dsp';

export interface SpectralRegion {
  from: number;
  to: number;
  low: number;
  high: number;
}

const SIZE = 4096;
const HOP = SIZE / 4;
const window = Float64Array.from({ length: SIZE }, (_, i) => Math.sin((Math.PI * (i + 0.5)) / SIZE));
const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function analyse(samples: Float32Array, start: number, re: Float64Array, im: Float64Array) {
  im.fill(0);
  for (let i = 0; i < SIZE; i++) re[i] = (samples[start + i] ?? 0) * window[i];
  fft(re, im);
}

export async function spectrogram(clip: AudioBuffer, columns: number, rows: number, highestHz: number, signal: AbortSignal) {
  const data = new Uint8ClampedArray(columns * rows * 4);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const power = new Float64Array(SIZE / 2 + 1);
  const channels = Array.from({ length: clip.numberOfChannels }, (_, index) => clip.getChannelData(index));
  const hzAt = (y: number) => highestHz * (20 / highestHz) ** (y / rows);
  for (let x = 0; x < columns; x++) {
    if (signal.aborted) return null;
    const start = Math.round((x / (columns - 1)) * clip.length) - SIZE / 2;
    power.fill(0);
    for (const channel of channels) {
      analyse(channel, start, re, im);
      for (let i = 0; i < power.length; i++) power[i] = Math.max(power[i], re[i] ** 2 + im[i] ** 2);
    }
    for (let y = 0; y < rows; y++) {
      const low = Math.max(1, Math.round((hzAt(y + 1) * SIZE) / clip.sampleRate));
      const high = Math.min(SIZE / 2, Math.max(low, Math.round((hzAt(y) * SIZE) / clip.sampleRate)));
      let max = 0;
      for (let k = low; k <= high; k++) max = Math.max(max, power[k]);
      const level = Math.max(0, Math.min(1, (10 * Math.log10(max / (SIZE / Math.PI) ** 2) + 85) / 80));
      const index = (y * columns + x) * 4;
      data[index] = 13 + 242 * level ** 2;
      data[index + 1] = 20 + 180 * level;
      data[index + 2] = 39 + 140 * Math.sin((level * Math.PI) / 2);
      data[index + 3] = 255;
    }
    if ((x & 31) === 31) await yieldFrame();
  }
  return new ImageData(data, columns, rows);
}

export async function editSpectrum(
  ctx: BaseAudioContext,
  clip: AudioBuffer,
  region: SpectralRegion,
  multiplier: number,
  isolate = false,
  signal?: AbortSignal,
) {
  const clipRate = clip.sampleRate;
  const output = ctx.createBuffer(clip.numberOfChannels, clip.length, clipRate);
  const first = Math.max(0, Math.floor(region.from * clipRate));
  const end = Math.min(clip.length, Math.ceil(region.to * clipRate));
  const transition = Math.max(1, Math.min(Math.round(clipRate * 0.008), Math.floor((end - first) / 2)));
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  const weights = Float64Array.from({ length: SIZE }, (_, i) => {
    const hz = (Math.min(i, SIZE - i) * clipRate) / SIZE;
    const feather = clipRate / SIZE;
    const weight = Math.max(0, Math.min(1, (hz - region.low) / feather + 0.5, (region.high - hz) / feather + 0.5));
    return isolate ? weight - 1 : weight * (multiplier - 1);
  });
  for (let channel = 0; channel < clip.numberOfChannels; channel++) {
    const input = clip.getChannelData(channel);
    const samples = output.getChannelData(channel);
    samples.set(input);
    for (let start = first - SIZE + HOP; start < end; start += HOP) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      analyse(input, start, re, im);
      for (let bin = 0; bin < SIZE; bin++) {
        re[bin] *= weights[bin];
        im[bin] *= -weights[bin];
      }
      fft(re, im);
      for (let i = Math.max(0, first - start); i < Math.min(SIZE, end - start); i++) {
        const position = start + i;
        const edgeIn = first === 0 ? 1 : (position - first) / transition;
        const edgeOut = end === clip.length ? 1 : (end - 1 - position) / transition;
        const taper = Math.min(1, edgeIn, edgeOut);
        // Four overlapping sine windows sum to two after analysis and synthesis.
        samples[position] += (re[i] * window[i] * taper) / (2 * SIZE);
      }
      if ((start - first + SIZE) % (HOP * 32) === 0) await yieldFrame();
    }
  }
  return output;
}
