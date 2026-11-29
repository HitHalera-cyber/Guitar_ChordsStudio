import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { audio } from '../../core/audio/engine';
import { editSpectrum, spectrogram, type SpectralRegion } from './spectral';

const WIDTH = 560;
const HEIGHT = 224;

export function Spectrogram({
  clip,
  busy,
  apply,
  undo,
  canUndo,
  pause,
  playing,
}: {
  clip: AudioBuffer;
  busy: boolean;
  apply: (region: SpectralRegion, factor: number, isolate: boolean) => void;
  undo: () => void;
  canUndo: boolean;
  pause: () => void;
  playing: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const preview = useRef<AudioBufferSourceNode | null>(null);
  const job = useRef<AbortController | null>(null);
  const [selection, setSelection] = useState<SpectralRegion | null>(null);
  const [gain, setGain] = useState(-12);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const ceiling = Math.min(20000, clip.sampleRate / 2);

  function stop() {
    job.current?.abort();
    job.current = null;
    preview.current?.stop();
    preview.current?.disconnect();
    preview.current = null;
  }

  useEffect(() => {
    const controller = new AbortController();
    void spectrogram(clip, WIDTH, HEIGHT, ceiling, controller.signal)
      .then((image) => {
        if (image && !controller.signal.aborted) canvas.current?.getContext('2d')?.putImageData(image, 0, 0);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось построить спектрограмму.');
      });
    return () => {
      controller.abort();
      stop();
    };
  }, [clip, ceiling]);

  useEffect(() => {
    if (playing) {
      stop();
      setListening(false);
    }
  }, [playing]);

  function point(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = (value: number, length: number) => Math.max(0, Math.min(1, value / length));
    return { x: ratio(event.clientX - rect.left, rect.width), y: ratio(event.clientY - rect.top, rect.height) };
  }

  function select(event: PointerEvent<HTMLDivElement>) {
    const anchor = drag.current;
    if (!anchor) return;
    const current = point(event);
    const hz = (y: number) => ceiling * (20 / ceiling) ** y;
    setSelection({
      from: Math.min(anchor.x, current.x) * clip.duration,
      to: Math.max(anchor.x, current.x) * clip.duration,
      low: hz(Math.max(anchor.y, current.y)),
      high: hz(Math.min(anchor.y, current.y)),
    });
  }

  const valid = selection && selection.to - selection.from >= 0.01 && selection.high - selection.low >= 1;

  async function listen() {
    if (listening) {
      stop();
      setListening(false);
      return;
    }
    if (!selection || !valid) return;
    pause();
    const controller = new AbortController();
    job.current = controller;
    setListening(true);
    setError('');
    try {
      const ctx = audio.context;
      const result = await editSpectrum(ctx, clip, selection, 1, true, controller.signal);
      if (controller.signal.aborted) return;
      const node = ctx.createBufferSource();
      node.buffer = result;
      node.connect(ctx.destination);
      node.onended = () => {
        if (preview.current !== node) return;
        preview.current = null;
        node.disconnect();
        setListening(false);
      };
      node.start(0, selection.from, selection.to - selection.from);
      preview.current = node;
    } catch {
      if (!controller.signal.aborted) {
        setListening(false);
        setError('Не удалось прослушать выделение.');
      }
    }
  }

  return (
    <section className="spectral-editor">
      <p className="hint">
        Выделите область мышью или пальцем. По горизонтали — время, по вертикали — частота. Яркость показывает уровень.
      </p>
      <div
        className="spectral-plot"
        onPointerDown={(event) => {
          if (event.button !== 0 || busy || listening) return;
          drag.current = point(event);
          setSelection(null);
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={select}
        onPointerUp={(event) => {
          select(event);
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      >
        <canvas ref={canvas} width={WIDTH} height={HEIGHT} aria-label="Спектрограмма записи" />
        <span className="spectral-ceiling">{Math.round(ceiling).toLocaleString('ru-RU')} Гц</span>
        <span className="spectral-floor">20 Гц</span>
        {selection && (
          <div
            className="spectral-selection"
            style={{
              left: `${(100 * selection.from) / clip.duration}%`,
              width: `${(100 * (selection.to - selection.from)) / clip.duration}%`,
              top: `${(100 * Math.log(selection.high / ceiling)) / Math.log(20 / ceiling)}%`,
              height: `${(100 * Math.log(selection.low / selection.high)) / Math.log(20 / ceiling)}%`,
            }}
          />
        )}
      </div>
      <div className="spectrum-controls">
        {selection && (
          <output>
            {selection.from.toFixed(2)}–{selection.to.toFixed(2)} с · {Math.round(selection.low)}–{Math.round(selection.high)} Гц
          </output>
        )}
        <label>
          Уровень{' '}
          <input
            type="number"
            aria-label="Изменение уровня области, дБ"
            min={-60}
            max={24}
            value={gain}
            onChange={(event) => setGain(Math.max(-60, Math.min(24, Number(event.target.value))))}
          />{' '}
          дБ
        </label>
        <button className="btn small" type="button" disabled={(!valid || busy) && !listening} onClick={listen}>
          {listening ? 'Остановить область' : 'Прослушать область'}
        </button>
        <button
          className="btn small"
          type="button"
          disabled={!valid || busy || listening}
          onClick={() => selection && apply(selection, 10 ** (gain / 20), false)}
        >
          Изменить уровень
        </button>
        <button
          className="btn small"
          type="button"
          disabled={!valid || busy || listening}
          onClick={() => selection && apply(selection, 0, false)}
        >
          Подавить частоты
        </button>
        <button
          className="btn small"
          type="button"
          disabled={!valid || busy || listening}
          onClick={() => selection && apply(selection, 1, true)}
        >
          Оставить частоты
        </button>
        <button className="btn small" type="button" disabled={!canUndo || busy || listening} onClick={undo}>
          Отменить правку
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
