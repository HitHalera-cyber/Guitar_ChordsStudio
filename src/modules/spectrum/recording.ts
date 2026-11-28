import { mic } from '../../services/mic';

export const MAX_SECONDS = 60;

/** PCM с выбранного канала до обработки Studio. Отдельная ветвь не прерывает запись в другом разделе. */
export function captureFragment(ctx: AudioContext, onLimit: () => void) {
  const samples = new Float32Array(ctx.sampleRate * MAX_SECONDS);
  const processor = ctx.createScriptProcessor(2048, 1, 1);
  let length = 0;
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    const count = Math.min(input.length, samples.length - length);
    samples.set(input.subarray(0, count), length);
    length += count;
    if (length === samples.length) onLimit();
  };
  const disconnect = mic.connectInput(processor);
  processor.connect(ctx.destination);
  return (save: boolean) => {
    processor.onaudioprocess = null;
    disconnect();
    processor.disconnect();
    if (!save || length === 0) return null;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    buffer.copyToChannel(samples.subarray(0, length), 0);
    return buffer;
  };
}
