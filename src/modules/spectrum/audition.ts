import { bandParameters, MAX_EQ_BANDS, updateEq, type EqBand } from './equalizer';
import type { FrequencyRange } from './plot';

export type AuditionMode = 'original' | 'eq' | 'isolate' | 'cut' | 'difference' | 'mute';

export interface AuditionSettings {
  mode: AuditionMode;
  band: FrequencyRange;
  bands: EqBand[];
  bandGain: number;
  outputGain: number;
}

/** Один граф обработки для прослушивания и экспорта. */
export function createAudition(
  ctx: BaseAudioContext,
  source: AudioBufferSourceNode,
  output: AudioNode,
  reference?: AnalyserNode,
  drySource: AudioBufferSourceNode = source,
) {
  const gains = { original: ctx.createGain(), eq: ctx.createGain(), isolate: ctx.createGain(), cut: ctx.createGain() };
  const volume = ctx.createGain();
  const quick = ctx.createBiquadFilter();
  quick.type = 'peaking';
  source.connect(quick);
  const equalizer = Array.from({ length: MAX_EQ_BANDS }, () => ctx.createBiquadFilter());
  let last: AudioNode = quick;
  for (const node of equalizer) last = last.connect(node);
  last.connect(gains.eq);
  drySource.connect(gains.original);
  if (reference) drySource.connect(reference);

  function connectFilter(type: 'bandpass' | 'notch', gain: GainNode) {
    const first = ctx.createBiquadFilter();
    const second = ctx.createBiquadFilter();
    first.type = type;
    second.type = type;
    last.connect(first).connect(second).connect(gain);
    return [first, second];
  }

  const stages = [...connectFilter('bandpass', gains.isolate), ...connectFilter('notch', gains.cut)];
  Object.values(gains).forEach((gain) => gain.connect(volume));
  volume.connect(output);

  return {
    update({ mode, band, bands, bandGain, outputGain }: AuditionSettings, immediately = false) {
      const now = ctx.currentTime;
      const set = (parameter: AudioParam, value: number) => {
        if (immediately) parameter.value = value;
        else parameter.setTargetAtTime(value, now, 0.012);
      };
      const { frequency, q } = bandParameters(band, ctx.sampleRate);
      for (const stage of [quick, ...stages]) {
        set(stage.frequency, frequency);
        set(stage.Q, q);
      }
      set(quick.gain, bandGain);
      equalizer.forEach((node, index) => updateEq(node, bands[index], set));
      for (const [name, gain] of Object.entries(gains)) {
        const level = mode === 'difference' ? (name === 'original' ? 1 : name === 'eq' ? -1 : 0) : Number(name === mode);
        set(gain.gain, level);
      }
      // Мгновенное отключение выхода для точной тишины, плавный возврат при снятии заглушения.
      if (mode === 'mute') {
        volume.gain.cancelScheduledValues(now);
        volume.gain.setValueAtTime(0, now);
      } else set(volume.gain, 10 ** (outputGain / 20));
    },
    disconnect() {
      for (const node of [quick, ...equalizer, ...stages, ...Object.values(gains), volume]) node.disconnect();
      reference?.disconnect();
    },
  };
}
