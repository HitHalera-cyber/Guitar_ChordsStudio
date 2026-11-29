import { useEffect, useEffectEvent, useMemo, useRef, useState, type ChangeEvent, type FormEvent, type PointerEvent } from 'react';
import { safeName, saveFile } from '../../core/export/download';
import { audio } from '../../core/audio/engine';
import { midiName } from '../../core/music/notes';
import { MIC_FRAME, mic } from '../../services/mic';
import { store } from '../../store';
import { createAudition, type AuditionMode, type AuditionSettings } from './audition';
import type { ModuleDef } from '../types';
import { drawSpectrum, frequencyAt, FULL_RANGE, peakAt, PLOT_LEFT, PLOT_RIGHT, zoomRange, type FrequencyRange, type Peak } from './plot';
import { captureFragment, MAX_SECONDS } from './recording';
import { createEqResponse, MAX_EQ_BANDS, type EqBand } from './equalizer';
import { decodeSample, renderSample } from './sample';
import { EqualizerControls, Waveform } from './SampleControls';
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
  const playback = useRef<{
    node: AudioBufferSourceNode;
    analyser: AnalyserNode;
    reference: AnalyserNode;
    audition: ReturnType<typeof createAudition>;
    started: number;
    offset: number;
  } | null>(null);
  const capture = useRef<((save: boolean) => AudioBuffer | null) | null>(null);
  const data = useRef<{ bins: Float32Array<ArrayBuffer>; binHz: number; source: AnalyserNode } | null>(null);
  const peaks = useRef<Float32Array | null>(null);
  const referenceBins = useRef<Float32Array<ArrayBuffer> | null>(null);
  const drag = useRef<{ x: number; pointerId: number } | null>(null);
  const suppressClick = useRef(false);
  const [band, setBand] = useState<FrequencyRange>([400, 500]);
  const [draftBand, setDraftBand] = useState<FrequencyRange | null>(null);
  const [bands, setBands] = useState<EqBand[]>([]);
  const nextBandId = useRef(1);
  const [bandGain, setBandGain] = useState(0);
  const [outputGain, setOutputGain] = useState(0);
  const [fadeIn, setFadeIn] = useState(5);
  const [fadeOut, setFadeOut] = useState(10);
  const [normalize, setNormalize] = useState(true);
  const [bits, setBits] = useState<16 | 24>(24);
  const [clipName, setClipName] = useState('sample');
  const [fileBusy, setFileBusy] = useState(false);
  const [fileError, setFileError] = useState('');
  const [mode, setMode] = useState<AuditionMode>('original');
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
    loadClip(recorded, 'sample');
  }

  const recording = useMicControl((ctx) => {
    capture.current = captureFragment(ctx, finishRecording);
    return () => {
      capture.current?.(false);
      capture.current = null;
    };
  });

  function toggleRecording() {
    if (fileBusy) return;
    if (recording.status === 'on') finishRecording();
    else {
      pause();
      void recording.toggle();
    }
  }

  const recordShortcut = useEffectEvent(toggleRecording);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = store.getState();
      if (event.code !== 'Space' || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (state.settings.view.tab !== 'spectrum' || state.paletteOpen || state.aboutOpen) return;
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, select, [contenteditable], [role="slider"], button:focus-visible, a:focus-visible')
      )
        return;
      event.preventDefault();
      if (!event.repeat) recordShortcut();
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  function stopPlayback() {
    const current = playback.current;
    if (!current) return;
    playback.current = null;
    current.node.onended = null;
    current.node.stop();
    current.node.disconnect();
    current.analyser.disconnect();
    current.audition.disconnect();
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

  function loadClip(buffer: AudioBuffer, name: string) {
    stopPlayback();
    setPlaying(false);
    setClip(buffer);
    setClipName(name);
    setBounds([0, buffer.duration]);
    setOffset(0);
  }

  async function importSample(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setFileBusy(true);
    setFileError('');
    try {
      const buffer = await decodeSample(file);
      if (buffer.duration > 120 || buffer.numberOfChannels > 2) throw new Error('Откройте моно- или стереофайл длительностью до 2 минут.');
      loadClip(buffer, file.name.replace(/\.[^.]+$/, ''));
    } catch (error) {
      setFileError(
        error instanceof Error && error.name === 'EncodingError'
          ? 'Не удалось прочитать этот аудиофайл.'
          : String(error instanceof Error ? error.message : error),
      );
    } finally {
      setFileBusy(false);
    }
  }

  function settings(): AuditionSettings {
    return { mode, band, bands, bandGain, outputGain };
  }

  async function exportSample() {
    if (!clip) return;
    setFileBusy(true);
    setFileError('');
    try {
      const wav = await renderSample(clip, bounds, settings(), fadeIn, fadeOut, normalize, bits);
      saveFile(wav, `${safeName(clipName)}-edited.wav`, 'audio/wav');
    } catch {
      setFileError('Не удалось сохранить WAV.');
    } finally {
      setFileBusy(false);
    }
  }

  function addEq(frequency = Math.round(Math.sqrt(band[0] * band[1]))) {
    if (bands.length >= MAX_EQ_BANDS) return;
    const id = nextBandId.current++;
    setBands([...bands, { id, type: 'peaking', frequency: Math.max(20, Math.min(20000, frequency)), gain: -6, q: 1, enabled: true }]);
    changeAudition('eq');
  }

  useEffect(() => {
    playback.current?.audition.update({ mode, band, bands, bandGain, outputGain });
  }, [mode, band, bands, bandGain, outputGain]);

  function changeAudition(nextMode: AuditionMode, nextBand = band) {
    peaks.current = null;
    if (playback.current) setFrozen(false);
    setMode(nextMode);
    setBand(nextBand);
  }

  function submitBand(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const low = Number(form.get('low'));
    const high = Number(form.get('high'));
    if (low >= FULL_RANGE[0] && high <= FULL_RANGE[1] && high - low >= 1) changeAudition(mode, [low, high]);
    else {
      const start = event.currentTarget.elements.namedItem('low') as HTMLInputElement;
      start.setCustomValidity('Нижняя граница должна быть как минимум на 1 Гц ниже верхней.');
      start.reportValidity();
    }
  }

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
    const reference = ctx.createAnalyser();
    reference.fftSize = analyser.fftSize;
    reference.smoothingTimeConstant = analyser.smoothingTimeConstant;
    const audition = createAudition(ctx, node, analyser, reference);
    audition.update(settings(), true);
    analyser.connect(ctx.destination);
    node.onended = () => {
      if (playback.current?.node !== node) return;
      playback.current = null;
      node.disconnect();
      analyser.disconnect();
      audition.disconnect();
      setOffset(bounds[0]);
      setPlaying(false);
    };
    setPlayError('');
    try {
      const started = ctx.currentTime;
      if (loop) node.start(started, start);
      else node.start(started, start, bounds[1] - start);
      playback.current = { node, analyser, reference, audition, started, offset: start };
      spectrum.stop();
      setShowingRecording(true);
      setFrozen(false);
      setPlaying(true);
    } catch {
      node.disconnect();
      analyser.disconnect();
      audition.disconnect();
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

  const response = useMemo(
    () =>
      bands.some((item) => item.enabled) || bandGain !== 0 ? createEqResponse(bands, band, bandGain, clip?.sampleRate ?? 48000) : null,
    [bands, band, bandGain, clip],
  );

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
          referenceBins.current = null;
        }
        const { bins } = data.current;
        source.getFloatFrequencyData(bins);
        const reference = playback.current?.reference;
        if (reference && mode !== 'original') {
          referenceBins.current ??= new Float32Array(reference.frequencyBinCount);
          reference.getFloatFrequencyData(referenceBins.current);
        }
        if (hold) {
          const maximum = (peaks.current ??= new Float32Array(bins).fill(-Infinity));
          for (let i = 0; i < bins.length; i++) maximum[i] = Math.max(maximum[i], bins[i]);
        }
      }
      const snapshot = data.current;
      drawSpectrum(
        context,
        snapshot?.bins ?? null,
        snapshot?.binHz ?? 1,
        range,
        hold ? peaks.current : null,
        marks,
        draftBand ?? band,
        showingRecording && mode !== 'original' ? referenceBins.current : null,
        response,
      );
      if (snapshot && hover !== null) {
        const peak = peakAt(hold && peaks.current ? peaks.current : snapshot.bins, snapshot.binHz, range, hover, graphWidth());
        setReading(peak ? describePeak(peak) : `${frequencyAt(hover, range).toFixed(1)} Гц`);
      }
    };
    frame = requestAnimationFrame(render);
    return () => cancelAnimationFrame(frame);
  }, [band, draftBand, frozen, hold, hover, marks, mode, range, response, showingRecording]);

  function graphWidth() {
    return Math.max(1, (canvas.current?.clientWidth ?? 0) - PLOT_LEFT - PLOT_RIGHT);
  }

  function pointerFraction(event: PointerEvent<HTMLCanvasElement>) {
    return (event.clientX - event.currentTarget.getBoundingClientRect().left - PLOT_LEFT) / graphWidth();
  }

  function selectedBand(from: number, to: number): FrequencyRange | null {
    if (Math.abs(from - to) * graphWidth() < 5) return null;
    const low = Math.round(frequencyAt(Math.min(from, to), range));
    const high = Math.round(frequencyAt(Math.max(from, to), range));
    return high > low ? [low, high] : null;
  }

  function movePointer(event: PointerEvent<HTMLCanvasElement>) {
    const x = pointerFraction(event);
    if (drag.current?.pointerId === event.pointerId) {
      setDraftBand(selectedBand(drag.current.x, x));
    }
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
        <button className="btn" type="button" disabled={fileBusy} onClick={toggleRecording}>
          {recording.status === 'on'
            ? 'Завершить запись'
            : recording.status === 'starting'
              ? 'Отменить запись'
              : 'Записать фрагмент (пробел)'}
        </button>
        <label className="sample-import">
          Открыть аудио
          <input
            aria-label="Открыть аудиофайл"
            type="file"
            accept="audio/*,.wav,.mp3,.flac,.m4a,.ogg"
            disabled={fileBusy || recording.status !== 'off'}
            onChange={importSample}
          />
        </label>
        {recording.status === 'on' && <span role="status">Идёт запись · до {MAX_SECONDS} с</span>}
      </div>
      <p className="hint">
        Для прослушивания микрофона наденьте наушники. График показывает спектр {showingRecording ? 'записи' : 'входа до обработки Studio'}.
      </p>
      {[monitor.error, spectrum.error, recording.error, playError, fileError].filter(Boolean).map((error, index) => (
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
          <span className="hint">
            {clipName} · {clip.duration.toFixed(2)} с
          </span>
        </div>
      )}
      {clip && (
        <>
          <Waveform
            clip={clip}
            bounds={bounds}
            seek={(time) => {
              pause();
              setOffset(time);
            }}
          />
          <details className="sample-export">
            <summary>Экспорт семпла</summary>
            <div className="spectrum-controls">
              <label>
                Вход, мс{' '}
                <input
                  aria-label="Нарастание, мс"
                  type="number"
                  min={0}
                  max={2000}
                  value={fadeIn}
                  onChange={(e) => setFadeIn(Math.max(0, Math.min(2000, Number(e.target.value))))}
                />
              </label>
              <label>
                Выход, мс{' '}
                <input
                  aria-label="Затухание, мс"
                  type="number"
                  min={0}
                  max={2000}
                  value={fadeOut}
                  onChange={(e) => setFadeOut(Math.max(0, Math.min(2000, Number(e.target.value))))}
                />
              </label>
              <label>
                <input type="checkbox" checked={normalize} onChange={(e) => setNormalize(e.target.checked)} /> Нормализация до −1 дБFS
              </label>
              <label>
                PCM{' '}
                <select value={bits} onChange={(e) => setBits(e.target.value === '16' ? 16 : 24)}>
                  <option value="24">24 бит</option>
                  <option value="16">16 бит</option>
                </select>
              </label>
              <button className="btn" type="button" disabled={fileBusy || recording.status !== 'off'} onClick={exportSample}>
                Сохранить WAV
              </button>
            </div>
            <p className="hint">В WAV попадёт выбранный отрезок с текущей обработкой. Фейды и нормализация применяются при экспорте.</p>
          </details>
        </>
      )}
      <form
        key={band.join('-')}
        className="spectrum-controls spectrum-band"
        onSubmit={submitBand}
        onInput={(event) => (event.currentTarget.elements.namedItem('low') as HTMLInputElement).setCustomValidity('')}
      >
        <label>
          От <input name="low" type="number" min={20} max={19999} defaultValue={band[0]} required /> Гц
        </label>
        <label>
          До <input name="high" type="number" min={21} max={20000} defaultValue={band[1]} required /> Гц
        </label>
        <button className="btn small" type="submit">
          Задать полосу
        </button>
        <div className="spectrum-controls" role="group" aria-label="Режим фильтра">
          <button className="btn small" type="button" aria-pressed={mode === 'original'} onClick={() => changeAudition('original')}>
            Оригинал
          </button>
          <button className="btn small" type="button" aria-pressed={mode === 'eq'} onClick={() => changeAudition('eq')}>
            Обработка
          </button>
          <button className="btn small" type="button" aria-pressed={mode === 'difference'} onClick={() => changeAudition('difference')}>
            Разница EQ
          </button>
          <button className="btn small" type="button" aria-pressed={mode === 'mute'} onClick={() => changeAudition('mute')}>
            Заглушить отрезок
          </button>
          <button className="btn small" type="button" aria-pressed={mode === 'isolate'} onClick={() => changeAudition('isolate')}>
            Оставить полосу
          </button>
          <button className="btn small" type="button" aria-pressed={mode === 'cut'} onClick={() => changeAudition('cut')}>
            Вырезать полосу
          </button>
        </div>
      </form>
      <EqualizerControls
        bands={bands}
        bandGain={bandGain}
        outputGain={outputGain}
        add={() => addEq()}
        update={(id, patch) => {
          setBands((previous) => previous.map((item) => (item.id === id ? { ...item, ...patch } : item)));
          if (mode === 'original') changeAudition('eq');
        }}
        remove={(id) => setBands((previous) => previous.filter((item) => item.id !== id))}
        setBandGain={(value) => {
          setBandGain(value);
          if (mode === 'original') changeAudition('eq');
        }}
        setOutputGain={setOutputGain}
      />
      <p className="hint">
        {clip
          ? 'Переключайте режимы во время воспроизведения. В режимах с фильтром пунктир показывает оригинал.'
          : 'Запишите фрагмент, чтобы послушать результат фильтрации.'}
      </p>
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
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return;
          const x = pointerFraction(event);
          if (x < 0 || x > 1) return;
          suppressClick.current = false;
          drag.current = { x, pointerId: event.pointerId };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={movePointer}
        onPointerUp={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return;
          const selected = selectedBand(drag.current.x, pointerFraction(event));
          drag.current = null;
          setDraftBand(null);
          if (selected) {
            suppressClick.current = true;
            changeAudition(mode, selected);
          }
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setDraftBand(null);
        }}
        onPointerLeave={() => {
          setHover(null);
        }}
        onClick={(event) => {
          if (suppressClick.current) return;
          const x = (event.clientX - event.currentTarget.getBoundingClientRect().left - PLOT_LEFT) / graphWidth();
          if (x >= 0 && x <= 1) markPeak(x);
        }}
      />
      <p className="hint spectrum-reading">
        {hover !== null && reading
          ? reading
          : 'Перетащите по графику, чтобы выбрать полосу. Клик отмечает пик, колесо приближает. Длинный пунктир — кривая EQ (шкала справа).'}
      </p>
      {marks.length > 0 && (
        <ol className="spectrum-marks">
          {marks.map((mark, index) => (
            <li key={index}>
              {describePeak(mark)}{' '}
              <button
                className="btn small"
                type="button"
                disabled={bands.length >= MAX_EQ_BANDS}
                onClick={() => addEq(Math.round(mark.hz))}
              >
                В EQ
              </button>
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
