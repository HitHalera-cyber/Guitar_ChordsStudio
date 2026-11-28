import type { FrequencyRange } from './plot';

export type AuditionMode = 'original' | 'isolate' | 'cut';

/** Кроссфейд между оригиналом и двумя вариантами обработки на одном источнике. */
export function createAudition(ctx: AudioContext, source: AudioBufferSourceNode, output: AnalyserNode, reference: AnalyserNode) {
  const gains = { original: ctx.createGain(), isolate: ctx.createGain(), cut: ctx.createGain() };

  function connectFilter(type: 'bandpass' | 'notch', gain: GainNode) {
    const first = ctx.createBiquadFilter();
    const second = ctx.createBiquadFilter();
    first.type = type;
    second.type = type;
    source.connect(first).connect(second).connect(gain);
    return [first, second];
  }

  source.connect(reference);
  source.connect(gains.original);
  const stages = [...connectFilter('bandpass', gains.isolate), ...connectFilter('notch', gains.cut)];
  Object.values(gains).forEach((gain) => gain.connect(output));

  return {
    update(mode: AuditionMode, [low, high]: FrequencyRange, immediately = false) {
      const now = ctx.currentTime;
      const set = (parameter: AudioParam, value: number) => {
        if (immediately) parameter.value = value;
        else parameter.setTargetAtTime(value, now, 0.012);
      };

      // Предыскажение границ для билинейного преобразования сохраняет ширину полосы у верхних частот.
      const maxHz = ctx.sampleRate / 2 - 1;
      const from = Math.tan((Math.PI * Math.min(low, maxHz - 1)) / ctx.sampleRate);
      const to = Math.tan((Math.PI * Math.min(high, maxHz)) / ctx.sampleRate);
      const center = Math.sqrt(from * to);
      for (const stage of stages) {
        set(stage.frequency, (Math.atan(center) * ctx.sampleRate) / Math.PI);
        set(stage.Q, center / (to - from));
      }
      for (const [name, gain] of Object.entries(gains)) set(gain.gain, Number(name === mode));
    },
    disconnect() {
      for (const node of [...stages, ...Object.values(gains)]) node.disconnect();
      reference.disconnect();
    },
  };
}
