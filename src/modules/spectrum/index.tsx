import { useEffect, useRef, useState } from 'react';
import { audio } from '../../core/audio/engine';
import { MIC_FRAME, mic } from '../../services/mic';
import type { ModuleDef } from '../types';
import { drawSpectrum } from './plot';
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

  async function toggle() {
    if (operation.current) {
      const current = operation.current;
      operation.current = null;
      current.stop?.();
      setStatus('off');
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

  return { status, error, toggle };
}

function SpectrumView() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const monitor = useMicControl(() => mic.startMonitoring());
  const spectrum = useMicControl((ctx) => {
    const element = canvas.current;
    const plot = element?.getContext('2d');
    if (!plot) throw new Error('Не удалось открыть график спектра.');
    const analyser = ctx.createAnalyser();
    analyser.fftSize = MIC_FRAME;
    analyser.smoothingTimeConstant = 0.65;
    const disconnect = mic.connectInput(analyser);
    const bins = new Float32Array(analyser.frequencyBinCount);
    let frame: number;
    const render = () => {
      analyser.getFloatFrequencyData(bins);
      drawSpectrum(plot, bins, ctx.sampleRate / analyser.fftSize);
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame);
      disconnect();
      plot.clearRect(0, 0, plot.canvas.width, plot.canvas.height);
    };
  });

  return (
    <div className="input-spectrum">
      <div>
        <button className="btn" type="button" aria-pressed={monitor.status === 'on'} onClick={monitor.toggle}>
          {monitor.status === 'on' ? 'Выключить прослушивание' : monitor.status === 'starting' ? 'Отменить прослушивание' : 'Слышать себя'}
        </button>
        <p className="hint">Наденьте наушники перед прослушиванием, чтобы звук из динамиков не попал обратно в микрофон.</p>
        {monitor.error && <p role="alert">{monitor.error}</p>}
      </div>
      <div>
        <button className="btn" type="button" aria-pressed={spectrum.status === 'on'} onClick={spectrum.toggle}>
          {spectrum.status === 'on' ? 'Остановить спектр' : spectrum.status === 'starting' ? 'Отменить запуск спектра' : 'Показать спектр'}
        </button>
        {spectrum.error && <p role="alert">{spectrum.error}</p>}
        <canvas ref={canvas} hidden={spectrum.status !== 'on'} aria-label="Спектр входного звука. Частота в герцах, уровень в дБFS." />
        <p className="hint">Спектр выбранного входа до фильтра и усиления Studio. Частота в герцах, уровень в дБFS.</p>
      </div>
    </div>
  );
}

export const spectrumModule: ModuleDef = {
  id: 'spectrum',
  title: 'Анализ звука',
  icon: '📊',
  group: 'tools',
  description: 'Проверка микрофона и живой спектр входного звука',
  keywords: ['микрофон', 'слышать себя', 'спектр', 'частота', 'АЧХ'],
  View: SpectrumView,
};
