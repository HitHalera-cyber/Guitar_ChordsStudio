import { encodeWavChannels } from '../../core/export/wav';
import { createAudition, type AuditionSettings } from './audition';

export async function decodeSample(file: File) {
  const bytes = await file.arrayBuffer();
  const view = new DataView(bytes);
  let sampleRate = 48000;
  // decodeAudioData resamples to its context. Keep the original rate for RIFF/WAVE.
  if (view.byteLength >= 12 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57415645) {
    for (let offset = 12; offset + 8 <= view.byteLength;) {
      const size = view.getUint32(offset + 4, true);
      if (view.getUint32(offset) === 0x666d7420 && size >= 16 && offset + 24 <= view.byteLength) {
        const rate = view.getUint32(offset + 12, true);
        if (rate >= 8000 && rate <= 192000) sampleRate = rate;
        break;
      }
      offset += 8 + size + (size % 2);
    }
  }
  return new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes);
}

export async function renderSample(
  clip: AudioBuffer,
  [from, to]: [number, number],
  settings: AuditionSettings,
  fadeInMs: number,
  fadeOutMs: number,
  normalize: boolean,
  bits: 16 | 24,
  original?: AudioBuffer,
) {
  const start = Math.round(from * clip.sampleRate);
  const length = Math.max(1, Math.round(to * clip.sampleRate) - start);
  const ctx = new OfflineAudioContext(clip.numberOfChannels, length, clip.sampleRate);
  const source = ctx.createBufferSource();
  source.buffer = clip;
  const dry = original && original !== clip && settings.mode === 'difference' ? ctx.createBufferSource() : null;
  if (dry) dry.buffer = original ?? null;
  const audition = createAudition(ctx, source, ctx.destination, undefined, dry ?? source);
  audition.update(settings, true);
  source.start(0, start / clip.sampleRate);
  dry?.start(0, start / clip.sampleRate);
  const result = await ctx.startRendering();
  const channels = Array.from({ length: result.numberOfChannels }, (_, channel) => result.getChannelData(channel));
  const fadeIn = Math.min(length, Math.round((fadeInMs * clip.sampleRate) / 1000));
  const fadeOut = Math.min(length, Math.round((fadeOutMs * clip.sampleRate) / 1000));
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const gain = Math.min(fadeIn ? i / fadeIn : 1, fadeOut ? (length - 1 - i) / fadeOut : 1, 1);
      channel[i] *= gain;
      peak = Math.max(peak, Math.abs(channel[i]));
    }
  }
  if (normalize && peak > 0) {
    const gain = 10 ** (-1 / 20) / peak;
    for (const channel of channels) for (let i = 0; i < channel.length; i++) channel[i] *= gain;
  }
  return encodeWavChannels(channels, clip.sampleRate, bits);
}
