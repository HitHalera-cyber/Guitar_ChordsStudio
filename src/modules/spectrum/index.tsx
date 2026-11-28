import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { audio } from '../../core/audio/engine';
import { midiName } from '../../core/music/notes';
import { MIC_FRAME, mic } from '../../services/mic';
import type { ModuleDef } from '../types';
import { drawSpectrum, frequencyAt, FULL_RANGE, peakAt, PLOT_LEFT, PLOT_RIGHT, zoomRange, type Peak } from './plot';
import { captureFragment, MAX_SECONDS } from './recording';
import './spectrum.css';

type Status = 'off' | 'starting' | 'on';

function useMicControl(connect: (ctx: AudioContext) => () => void) {
  const operation = useRef<{ stop?: () => void } | null>(null);
  const [status, setStatus] = useState<Status>('off');
  const [error, setError] = useState('');

  useEffect(() => {
    return () => {
      const current = operation.current;
      operation.current = null;
      current?.stop?.();
    };
  }, []);

  function stop() {
    const current = operation.current;
    operation.current = null;
    current?.stop?.();
    setStatus('off');
  }

  async function toggle() {
    if (operation.current) {
      stop();
      return;
    }

    const current: { stop?: () => void } = {};
    operation.current = current;
    setError('');
    setStatus('starting');
    try {
      const ctx = audio.context;
      await mic.acquire();
      if (operation.current !== current) {
        mic.release();
        return;
      }
      try {
        const disconnect = connect(ctx);
        current.stop = () => {
          try {
            disconnect();
          } finally {
            mic.release();
          }
        };
      } catch (cause) {
        mic.release();
        throw cause;
      }
      setStatus('on');
    } catch (cause) {
      if (operation.current !== current) return;
      operation.current = null;
      setStatus('off');
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return { status, error, toggle, stop };
}

function describePeak({ hz, db }: Peak) {
  const note = Math.round(69 + 12 * Math.log2(hz / 440));
  return `${hz.toFixed(1)} Гц · ${db.toFixed(1)} дБFS · ${midiName(note)}`;
}

function SpectrumView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const live = useRef<AnalyserNode | null>(null);
  const playback = useRef<{ node: AudioBufferSourceNode; analyser: AnalyserNode; started: number; offset: number } | null>(null);
  const capture = useRef<((save: boolean) => AudioBuffer | null) | null>(null);
  const data = useRef<{ bins: Float32Array<ArrayBuffer>; binHz: number; source: AnalyserNode } | null>(null);
  const peaks = useRef<Float32Array | null>(null);
  const [range, setRange] = useState(FULL_RANGE);
  const [hover, setHover] = useState<number | null>(null);
  const [reading, setReading] = useState('');
  const [marks, setMarks] = useState<Peak[]>([]);
  const [frozen, setFrozen] = useState(false);
  const [hold, setHold] = useState(false);
  const [clip, setClip] = useState<AudioBuffer | null>(null);
  const [bounds, setBounds] = useState<[number, number]>([0, 0]);
  const [offset, setOffset] = useState(0);
  const [loop, setLoop] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [showingRecording, setShowingRecording] = useState(false);
  const [playError, setPlayError] = useState('');

  const monitor = useMicControl(() => mic.startMonitoring());
  const spectrum = useMicControl((ctx) => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = MIC_FRAME;
    analyser.smoothingTimeConstant = 0.65;
    const disconnect = mic.connectInput(analyser);
    live.current = analyser;
    setShowingRecording(false);
    setFrozen(false);
    return () => {
      disconnect();
      live.current = null;
    };
  });

  function finishRecording() {
    const recorded = capture.current?.(true);
    capture.current = null;
    recording.stop();
    if (!recorded) return;
    setClip(recorded);
    setBounds([0, recorded.duration]);
    setOffset(0);
  }

  const recording = useMicControl((ctx) => {
    capture.current = captureFragment(ctx, finishRecording);
    return () => {
      capture.current?.(false);
      capture.current = null;
    };
  });

  function stopPlayback() {
    const current = playback.current;
    if (!current) return;
    playback.current = null;
    current.node.onended = null;
    current.node.stop();
    current.node.disconnect();
    current.analyser.disconnect();
  }

  function pause() {
    const current = playback.current;
    if (!current) return;
    const elapsed = current.offset - bounds[0] + current.node.context.currentTime - current.started;
    const duration = bounds[1] - bounds[0];
    setOffset(bounds[0] + (loop ? elapsed % duration : Math.min(duration, elapsed)));
    stopPlayback();
    setPlaying(false);
  }

  useEffect(() => stopPlayback, []);

  function play() {
    if (!clip) return;
    const ctx = audio.context;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = MIC_FRAME;
    analyser.smoothingTimeConstant = 0.35;
    const node = ctx.createBufferSource();
    const start = offset >= bounds[1] || offset < bounds[0] ? bounds[0] : offset;
    node.buffer = clip;
    node.loop = loop;
    node.loopStart = bounds[0];
    node.loopEnd = bounds[1];
    node.connect(analyser).connect(ctx.destination);
    node.onended = () => {
      if (playback.current?.node !== node) return;
      playback.current = null;
      node.disconnect();
      analyser.disconnect();
      setOffset(bounds[0]);
      setPlaying(false);
    };
    setPlayError('');
    try {
      const started = ctx.currentTime;
      if (loop) node.start(started, start);
      else node.start(started, start, bounds[1] - start);
      playback.current = { node, analyser, started, offset: start };
      spectrum.stop();
      setShowingRecording(true);
      setFrozen(false);
      setPlaying(true);
    } catch {
      node.disconnect();
      analyser.disconnect();
      setPlayError('Не удалось воспроизвести фрагмент.');
    }
  }

  useEffect(() => {
    const element = canvas.current;
    const plot = element?.getContext('2d');
    if (!element || !plot) return;
    const wheel = (event: WheelEvent) => {
      const width = element.clientWidth - PLOT_LEFT - PLOT_RIGHT;
      const x = (event.clientX - element.getBoundingClientRect().left - PLOT_LEFT) / width;
      if (width <= 0 || x < 0 || x > 1) return;
      event.preventDefault();
      setRange((previous) => zoomRange(previous, x, event.deltaY < 0 ? 0.75 : 1.33));
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, []);

  useEffect(() => {
    const plot = canvas.current?.getContext('2d');
    if (!plot) return;
    const context = plot;
    let frame: number;
    let last = -Infinity;
    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      if (now - last < 32) return;
      last = now;
      const source = playback.current?.analyser ?? live.current;
      if (source && !frozen) {
        if (data.current?.source !== source) {
          data.current = {
            source,
            bins: new Float32Array(source.frequencyBinCount),
            binHz: source.context.sampleRate / source.fftSize,
          };
          peaks.current = null;
        }
        const { bins } = data.current;
        source.getFloatFrequencyData(bins);
        if (hold) {
          const maximum = (peaks.current ??= new Float32Array(bins).fill(-Infinity));
          for (let i = 0; i < bins.length; i++) maximum[i] = Math.max(maximum[i], bins[i]);
        }
      }
      const snapshot = data.current;
      drawSpectrum(context, snapshot?.bins ?? null, snapshot?.binHz ?? 1, range, hold ? peaks.current : null, marks);
      if (snapshot && hover !== null) {
        const peak = peakAt(hold && peaks.current ? peaks.current : snapshot.bins, snapshot.binHz, range, hover, graphWidth());
        setReading(peak ? describePeak(peak) : `${frequencyAt(hover, range).toFixed(1)} Гц`);
      }
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [frozen, hold, hover, marks, range]);

  function graphWidth() {
    return Math.max(1, (canvas.current?.clientWidth ?? 0) - PLOT_LEFT - PLOT_RIGHT);
  }

  function movePointer(event: PointerEvent<HTMLCanvasElement>) {
    const x = (event.clientX - event.currentTarget.getBoundingClientRect().left - PLOT_LEFT) / graphWidth();
    setHover(x >= 0 && x <= 1 ? x : null);
  }

  function markPeak(fraction: number) {
    const snapshot = data.current;
    if (!snapshot) return;
    const peak = peakAt(hold && peaks.current ? peaks.current : snapshot.bins, snapshot.binHz, range, fraction, graphWidth());
    if (peak) setMarks((previous) => [...previous, peak]);
  }

  function changeBound(index: 0 | 1, value: number) {
    if (!clip || !Number.isFinite(value)) return;
    pause();
    const minimum = Math.min(0.01, clip.duration);
    const next: [number, number] = [...bounds];
    next[index] =
      index === 0 ? Math.max(0, Math.min(bounds[1] - minimum, value)) : Math.min(clip.duration, Math.max(bounds[0] + minimum, value));
    setBounds(next);
    setOffset(next[0]);
  }

  return (
    <div className="input-spectrum">
      <div className="spectrum-controls">
        <button className="btn" type="button" aria-pressed={monitor.status === 'on'} onClick={monitor.toggle}>
          {monitor.status === 'on' ? 'Выключить прослушивание' : monitor.status === 'starting' ? 'Отменить прослушивание' : 'Слышать себя'}
        </button>
        <button className="btn" type="button" disabled={playing} aria-pressed={spectrum.status === 'on'} onClick={spectrum.toggle}>
          {spectrum.status === 'on' ? 'Остановить спектр' : spectrum.status === 'starting' ? 'Отменить запуск спектра' : 'Показать спектр'}
        </button>
        <button className="btn" type="button" disabled={playing} onClick={recording.status === 'on' ? finishRecording : recording.toggle}>
          {recording.status === 'on' ? 'Завершить запись' : recording.status === 'starting' ? 'Отменить запись' : 'Записать фрагмент'}
        </button>
        {recording.status === 'on' && <span role="status">Идёт запись · до {MAX_SECONDS} с</span>}
      </div>
      <p className="hint">
        Для прослушивания микрофона наденьте наушники. График показывает спектр {showingRecording ? 'записи' : 'входа до обработки Studio'}.
      </p>
      {[monitor.error, spectrum.error, recording.error, playError].filter(Boolean).map((error, index) => (
        <p key={index} role="alert">
          {error}
        </p>
      ))}
      {clip && (
        <div className="spectrum-controls spectrum-playback">
          <button className="btn" type="button" disabled={recording.status !== 'off'} onClick={playing ? pause : play}>
            {playing ? 'Пауза' : 'Воспроизвести'}
          </button>
          <label>
            <input
              type="checkbox"
              checked={loop}
              onChange={(event) => {
                pause();
                setLoop(event.target.checked);
              }}
            />{' '}
            Повтор
          </label>
          <label>
            От, с{' '}
            <input
              type="range"
              min="0"
              max={bounds[1]}
              step="0.01"
              aria-label="Начало отрезка"
              value={bounds[0]}
              onChange={(event) => changeBound(0, event.target.valueAsNumber)}
            />
          </label>
          <label>
            До, с{' '}
            <input
              type="range"
              min={bounds[0]}
              max={clip.duration}
              step="0.01"
              aria-label="Конец отрезка"
              value={bounds[1]}
              onChange={(event) => changeBound(1, event.target.valueAsNumber)}
            />
          </label>
          <label>
            Позиция{' '}
            <input
              type="range"
              min={bounds[0]}
              max={bounds[1]}
              step="0.01"
              disabled={playing}
              value={offset}
              onChange={(event) => setOffset(event.target.valueAsNumber)}
            />
          </label>
          <span className="hint">Запись {clip.duration.toFixed(2)} с</span>
        </div>
      )}
      <div className="spectrum-controls">
        <button
          className="btn small"
          type="button"
          onClick={() => setRange((previous) => zoomRange(previous, 0.5, 0.75))}
          aria-label="Приблизить спектр"
        >
          ＋
        </button>
        <button
          className="btn small"
          type="button"
          onClick={() => setRange((previous) => zoomRange(previous, 0.5, 1.33))}
          aria-label="Отдалить спектр"
        >
          −
        </button>
        <button className="btn small" type="button" onClick={() => setRange(FULL_RANGE)}>
          20–20 000 Гц
        </button>
        <button className="btn small" type="button" aria-pressed={frozen} onClick={() => setFrozen(!frozen)}>
          {frozen ? 'Продолжить график' : 'Заморозить'}
        </button>
        <button
          className="btn small"
          type="button"
          aria-pressed={hold}
          onClick={() => {
            peaks.current = null;
            setHold(!hold);
          }}
        >
          Удерживать пики
        </button>
        {hold && (
          <button
            className="btn small"
            type="button"
            onClick={() => {
              peaks.current = null;
            }}
          >
            Сбросить максимумы
          </button>
        )}
      </div>
      <canvas
        ref={canvas}
        aria-label="Спектр звука. Частота в герцах, уровень в дБFS."
        onPointerMove={movePointer}
        onPointerLeave={() => {
          setHover(null);
        }}
        onClick={(event) => {
          const x = (event.clientX - event.currentTarget.getBoundingClientRect().left - PLOT_LEFT) / graphWidth();
          if (x >= 0 && x <= 1) markPeak(x);
        }}
      />
      <p className="hint spectrum-reading">
        {hover !== null && reading ? reading : 'Колесо приближает область под курсором. Нажмите на график, чтобы отметить ближайший пик.'}
      </p>
      {marks.length > 0 && (
        <ol className="spectrum-marks">
          {marks.map((mark, index) => (
            <li key={index}>
              {describePeak(mark)}{' '}
              <button
                className="btn small"
                type="button"
                aria-label={`Удалить метку ${index + 1}`}
                onClick={() => setMarks((previous) => previous.filter((_, i) => i !== index))}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export const spectrumModule: ModuleDef = {
  id: 'spectrum',
  title: 'Анализ звука',
  icon: '📊',
  group: 'tools',
  description: 'Проверка микрофона, спектр и запись для исследования частот',
  keywords: ['микрофон', 'слышать себя', 'спектр', 'частота', 'АЧХ', 'пики'],
  View: SpectrumView,
};
