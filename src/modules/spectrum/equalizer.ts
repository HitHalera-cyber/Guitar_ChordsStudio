import type { FrequencyRange } from './plot';

export type EqType = 'peaking' | 'lowshelf' | 'highshelf' | 'lowpass' | 'highpass' | 'notch';
export interface EqBand {
  id: number;
  type: EqType;
  frequency: number;
  gain: number;
  q: number;
  enabled: boolean;
}

export const MAX_EQ_BANDS = 8;
export const EQ_TYPES: Record<EqType, string> = {
  peaking: 'Колокол',
  lowshelf: 'Нижняя полка',
  highshelf: 'Верхняя полка',
  lowpass: 'Срез верхов',
  highpass: 'Срез низов',
  notch: 'Узкий вырез',
};

export function updateEq(node: BiquadFilterNode, band: EqBand | undefined, set: (param: AudioParam, value: number) => void) {
  const active = band?.enabled ? band : undefined;
  node.type = active?.type ?? 'peaking';
  set(node.frequency, Math.min(active?.frequency ?? 1000, node.context.sampleRate / 2 - 1));
  const q = active?.q ?? 1;
  set(node.Q, active?.type === 'lowpass' || active?.type === 'highpass' ? 20 * Math.log10(q) : q);
  set(node.gain, active?.gain ?? 0);
}

/** Центр и добротность по границам полосы с учётом частоты дискретизации. */
export function bandParameters([low, high]: FrequencyRange, sampleRate: number) {
  const maxHz = sampleRate / 2 - 1;
  const from = Math.tan((Math.PI * Math.min(low, maxHz - 1)) / sampleRate);
  const to = Math.tan((Math.PI * Math.min(high, maxHz)) / sampleRate);
  const center = Math.sqrt(from * to);
  return { frequency: (Math.atan(center) * sampleRate) / Math.PI, q: center / (to - from) };
}

export function createEqResponse(bands: EqBand[], range: FrequencyRange, bandGain: number, sampleRate: number) {
  const ctx = new OfflineAudioContext(1, 1, sampleRate);
  const samples = new Float32Array(256);
  const magnitudes = new Float32Array(samples.length);
  const phase = new Float32Array(samples.length);
  const db = new Float32Array(samples.length);
  const nyquist = sampleRate / 2;
  for (let i = 0; i < samples.length; i++) samples[i] = Math.min(nyquist, 20 * 1000 ** (i / (samples.length - 1)));
  const quick: EqBand = { id: 0, type: 'peaking', ...bandParameters(range, sampleRate), gain: bandGain, enabled: bandGain !== 0 };
  for (const band of [quick, ...bands]) {
    if (!band.enabled) continue;
    const node = ctx.createBiquadFilter();
    updateEq(node, band, (param, value) => (param.value = value));
    node.getFrequencyResponse(samples, magnitudes, phase);
    for (let i = 0; i < samples.length; i++) db[i] += 20 * Math.log10(Math.max(1e-6, magnitudes[i]));
  }
  return { frequencies: samples, db };
}
