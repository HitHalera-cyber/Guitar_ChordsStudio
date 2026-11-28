/** Логарифмическая шкала частоты, по каждому пикселю сохраняем самый сильный бин БПФ. */
export function drawSpectrum(plot: CanvasRenderingContext2D, bins: Float32Array, binHz: number) {
  const canvas = plot.canvas;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * scale);
  const pixelHeight = Math.round(height * scale);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;

  const left = 45;
  const top = 20;
  const right = width - 12;
  const bottom = height - 25;
  if (right <= left || bottom <= top) return;

  const minHz = 20;
  const maxHz = Math.min(20000, bins.length * binHz);
  const minDb = -100;
  const logRange = Math.log(maxHz / minHz);
  const xOf = (hz: number) => left + ((right - left) * Math.log(hz / minHz)) / logRange;
  const yOf = (db: number) => top + ((bottom - top) * -Math.max(minDb, Math.min(0, db))) / -minDb;
  const textColor = getComputedStyle(canvas).color;

  plot.setTransform(scale, 0, 0, scale, 0, 0);
  plot.clearRect(0, 0, width, height);
  plot.font = '11px system-ui';
  plot.fillStyle = textColor;
  plot.strokeStyle = textColor;
  plot.fillText('дБFS', 6, 13);
  plot.fillText('Гц', right - 13, height - 5);

  plot.beginPath();
  for (const db of [0, -20, -40, -60, -80, -100]) {
    const y = yOf(db);
    plot.fillText(String(db), 8, y + 4);
    plot.moveTo(left, y);
    plot.lineTo(right, y);
  }
  for (const hz of [20, 100, 1000, 10000]) {
    if (hz > maxHz) break;
    const x = xOf(hz);
    plot.fillText(String(hz), x - 6, bottom + 15);
    plot.moveTo(x, top);
    plot.lineTo(x, bottom);
  }
  plot.globalAlpha = 0.22;
  plot.stroke();
  plot.globalAlpha = 1;

  plot.beginPath();
  plot.moveTo(left, yOf(bins[Math.round(minHz / binHz)]));
  for (let x = left + 1; x <= right; x++) {
    const lowHz = minHz * Math.exp(((x - 1 - left) / (right - left)) * logRange);
    const highHz = minHz * Math.exp(((x - left) / (right - left)) * logRange);
    const start = Math.floor(lowHz / binHz);
    const end = Math.min(bins.length - 1, Math.floor(highHz / binHz));
    let db = minDb;
    for (let bin = start; bin <= end; bin++) db = Math.max(db, bins[bin]);
    plot.lineTo(x, yOf(db));
  }
  plot.stroke();
}
