import type { EqBand } from './equalizer';

export interface Peak {
  hz: number;
  db: number;
}

export type FrequencyRange = readonly [number, number];
export const FULL_RANGE: FrequencyRange = [20, 20000];
export const PLOT_TOP = 24;
export const PLOT_BOTTOM = 30;

export function eqPoint(band: EqBand, width: number, height: number, [low, high]: FrequencyRange) {
  const span = height - PLOT_TOP - PLOT_BOTTOM;
  const gain = band.type === 'peaking' || band.type.endsWith('shelf') ? band.gain : 0;
  return {
    x: PLOT_LEFT + ((width - PLOT_LEFT - PLOT_RIGHT) * Math.log(band.frequency / low)) / Math.log(high / low),
    y: PLOT_TOP + span * (0.5 - gain / 72),
  };
}

export const PLOT_LEFT = 52;
export const PLOT_RIGHT = 24;

export function frequencyAt(fraction: number, [low, high]: FrequencyRange) {
  return low * (high / low) ** Math.max(0, Math.min(1, fraction));
}

export function zoomRange(range: FrequencyRange, fraction: number, factor: number): FrequencyRange {
  const fullSpan = Math.log(FULL_RANGE[1] / FULL_RANGE[0]);
  const span = Math.min(fullSpan, Math.max(Math.log(1.1), Math.log(range[1] / range[0]) * factor));
  const anchor = Math.log(frequencyAt(fraction, range));
  const start = Math.max(Math.log(FULL_RANGE[0]), Math.min(Math.log(FULL_RANGE[1]) - span, anchor - fraction * span));
  return [Math.exp(start), Math.exp(start + span)];
}

export function peakAt(bins: Float32Array, binHz: number, range: FrequencyRange, fraction: number, plotWidth: number): Peak | null {
  const tolerance = 10 / plotWidth;
  const from = Math.max(1, Math.round(frequencyAt(fraction - tolerance, range) / binHz));
  const to = Math.min(bins.length - 1, Math.round(frequencyAt(fraction + tolerance, range) / binHz));
  let peak = from;
  for (let i = from + 1; i <= to; i++) if (bins[i] > bins[peak]) peak = i;
  if (from > to || !Number.isFinite(bins[peak])) return null;
  return { hz: peak * binHz, db: bins[peak] };
}

/** Логарифмическая шкала, каждый столбец сохраняет самый сильный бин БПФ. */
export function drawSpectrum(
  plot: CanvasRenderingContext2D,
  bins: Float32Array | null,
  binHz: number,
  range: FrequencyRange,
  held: Float32Array | null,
  marks: Peak[],
  band: FrequencyRange,
  reference: Float32Array | null,
  response: { frequencies: Float32Array; db: Float32Array } | null,
  bands: EqBand[],
  selected: number | null,
) {
  const canvas = plot.canvas;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

  const left = PLOT_LEFT;
  const top = PLOT_TOP;
  const right = width - PLOT_RIGHT;
  const bottom = height - PLOT_BOTTOM;
  if (right <= left || bottom <= top) return;
  const [low, high] = range;
  const xOf = (hz: number) => left + ((right - left) * Math.log(hz / low)) / Math.log(high / low);
  const yOf = (db: number) => top + ((bottom - top) * -Math.max(-100, Math.min(0, db))) / 100;
  const style = getComputedStyle(canvas);
  const accent = style.getPropertyValue('--accent').trim() || style.color;

  plot.setTransform(scale, 0, 0, scale, 0, 0);
  plot.clearRect(0, 0, width, height);
  plot.font = '12px system-ui';
  plot.fillStyle = style.color;
  plot.strokeStyle = style.color;
  plot.textAlign = 'left';
  plot.fillText('дБFS', 8, 15);
  plot.fillText('Гц', right - 16, 15);

  const bandStart = xOf(Math.max(low, band[0]));
  const bandEnd = xOf(Math.min(high, band[1]));
  if (bandEnd > bandStart) {
    plot.fillStyle = accent;
    plot.globalAlpha = 0.18;
    plot.fillRect(bandStart, top, bandEnd - bandStart, bottom - top);
    plot.globalAlpha = 1;
    plot.fillStyle = style.color;
  }

  plot.beginPath();
  for (const db of [0, -20, -40, -60, -80, -100]) {
    const y = yOf(db);
    plot.fillText(String(db), 8, y + 4);
    plot.moveTo(left, y);
    plot.lineTo(right, y);
  }
  const ticks = [low, ...[50, 100, 200, 500, 1000, 2000, 5000, 10000].filter((hz) => hz > low && hz < high), high];
  let lastX = -Infinity;
  plot.textAlign = 'center';
  for (const hz of ticks) {
    const x = xOf(hz);
    if (hz !== high && (x - lastX < 48 || (hz !== low && right - x < 55))) continue;
    plot.fillText(String(Math.round(hz)), x, bottom + 18);
    plot.moveTo(x, top);
    plot.lineTo(x, bottom);
    lastX = x;
  }
  plot.globalAlpha = 0.2;
  plot.stroke();
  plot.globalAlpha = 1;

  function trace(values: Float32Array, color: string) {
    plot.strokeStyle = color;
    plot.beginPath();
    let started = false;
    for (let x = left; x <= right; x++) {
      const from = Math.round(frequencyAt((x - 1 - left) / (right - left), range) / binHz);
      if (from >= values.length) break;
      const to = Math.min(values.length - 1, Math.round(frequencyAt((x - left) / (right - left), range) / binHz));
      let db = -100;
      for (let i = from; i <= to; i++) db = Math.max(db, values[i]);
      if (started) plot.lineTo(x, yOf(db));
      else plot.moveTo(x, yOf(db));
      started = true;
    }
    plot.stroke();
  }

  if (reference) {
    plot.globalAlpha = 0.65;
    plot.setLineDash([2, 3]);
    trace(reference, style.color);
    plot.setLineDash([]);
    plot.globalAlpha = 1;
  }
  if (held) {
    plot.setLineDash([5, 4]);
    trace(held, style.color);
    plot.setLineDash([]);
  }
  if (bins) trace(bins, accent);
  if (response) {
    const middle = (top + bottom) / 2;
    const responseY = (db: number) => middle - (Math.max(-36, Math.min(36, db)) / 72) * (bottom - top);
    plot.save();
    plot.beginPath();
    plot.rect(left, top, right - left, bottom - top);
    plot.clip();
    plot.beginPath();
    for (let i = 0; i < response.frequencies.length; i++) {
      const x = xOf(response.frequencies[i]);
      const y = responseY(response.db[i]);
      if (i === 0) plot.moveTo(x, y);
      else plot.lineTo(x, y);
    }
    plot.lineWidth = 2;
    plot.setLineDash([8, 4]);
    plot.strokeStyle = style.color;
    plot.stroke();
    plot.restore();
    plot.fillStyle = style.color;
    plot.textAlign = 'right';
    for (const db of [36, 0, -36]) plot.fillText(`${db > 0 ? '+' : ''}${db}`, right - 3, responseY(db) + (db === 36 ? 12 : -4));
    plot.textAlign = 'center';
  }
  plot.fillStyle = accent;
  marks.forEach(({ hz, db }, index) => {
    if (hz < low || hz > high) return;
    const x = xOf(hz);
    const y = yOf(db);
    plot.beginPath();
    plot.arc(x, y, 4, 0, 2 * Math.PI);
    plot.fill();
    plot.fillText(String(index + 1), x, y - 8);
  });
  bands.forEach((band, index) => {
    const { x, y } = eqPoint(band, width, height, range);
    if (x < left || x > right) return;
    plot.fillStyle = band.enabled ? accent : style.color;
    plot.globalAlpha = band.enabled ? 1 : 0.45;
    plot.beginPath();
    plot.arc(x, y, band.id === selected ? 9 : 7, 0, 2 * Math.PI);
    plot.fill();
    plot.globalAlpha = 1;
    plot.strokeStyle = style.color;
    if (band.id === selected) plot.stroke();
    plot.fillStyle = style.color;
    plot.fillText(String(index + 1), x, y - 12);
  });
}
