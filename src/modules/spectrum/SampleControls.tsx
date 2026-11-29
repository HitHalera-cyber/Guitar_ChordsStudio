import { useEffect, useRef } from 'react';
import { EQ_TYPES, MAX_EQ_BANDS, type EqBand, type EqType } from './equalizer';

export function EqualizerControls({
  bands,
  bandGain,
  outputGain,
  selected,
  solo,
  toggleSolo,
  add,
  update,
  remove,
  setBandGain,
  setOutputGain,
}: {
  bands: EqBand[];
  bandGain: number;
  outputGain: number;
  selected: number | null;
  solo: boolean;
  toggleSolo: () => void;
  add: () => void;
  update: (id: number, patch: Partial<EqBand>) => void;
  remove: (id: number) => void;
  setBandGain: (value: number) => void;
  setOutputGain: (value: number) => void;
}) {
  return (
    <div className="sample-eq">
      <div className="spectrum-controls">
        <label>
          Выбранная полоса {bandGain} дБ
          <input
            aria-label="Усиление выделенной полосы"
            type="range"
            min={-36}
            max={18}
            value={bandGain}
            onChange={(e) => setBandGain(e.target.valueAsNumber)}
          />
        </label>
        <label>
          Выход {outputGain} дБ
          <input
            aria-label="Усиление выхода"
            type="range"
            min={-36}
            max={12}
            value={outputGain}
            onChange={(e) => setOutputGain(e.target.valueAsNumber)}
          />
        </label>
        <button className="btn small" type="button" disabled={bands.length >= MAX_EQ_BANDS} onClick={add}>
          Добавить полосу
        </button>
      </div>
      {bands.map(
        (band, index) =>
          band.id === selected && (
            <div key={band.id} className="spectrum-controls sample-eq-band" role="group" aria-label={`Полоса ${index + 1}`}>
              <strong>Полоса {index + 1}</strong>
              <button className="btn small" type="button" aria-pressed={solo} onClick={toggleSolo}>
                Соло
              </button>
              <label>
                <input type="checkbox" checked={band.enabled} onChange={(e) => update(band.id, { enabled: e.target.checked })} /> Активна
              </label>
              <label>
                Тип{' '}
                <select value={band.type} onChange={(e) => update(band.id, { type: e.target.value as EqType })}>
                  {Object.entries(EQ_TYPES).map(([type, label]) => (
                    <option key={type} value={type}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Гц{' '}
                <Parameter
                  min={20}
                  max={20000}
                  step={1}
                  value={band.frequency}
                  onChange={(value) => update(band.id, { frequency: value })}
                />
              </label>
              {(band.type === 'peaking' || band.type.endsWith('shelf')) && (
                <label>
                  дБ <Parameter min={-36} max={18} step={0.1} value={band.gain} onChange={(value) => update(band.id, { gain: value })} />
                </label>
              )}
              {!band.type.endsWith('shelf') && (
                <label>
                  Q <Parameter min={0.1} max={40} step={0.01} value={band.q} onChange={(value) => update(band.id, { q: value })} />
                </label>
              )}
              <button className="btn small" type="button" onClick={() => remove(band.id)}>
                Удалить полосу
              </button>
            </div>
          ),
      )}
    </div>
  );
}

function Parameter({
  min,
  max,
  step,
  value,
  onChange,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <input
      key={value}
      type="number"
      min={min}
      max={max}
      step={step}
      defaultValue={value}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
      }}
      onBlur={(e) => {
        const next = e.currentTarget.valueAsNumber;
        const valid = Number.isFinite(next) ? Math.max(min, Math.min(max, next)) : value;
        e.currentTarget.value = String(valid);
        onChange(valid);
      }}
    />
  );
}

export function Waveform({
  clip,
  bounds,
  seek,
  trim,
}: {
  clip: AudioBuffer;
  bounds: [number, number];
  seek: (time: number) => void;
  trim: (index: 0 | 1, time: number) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const element = canvas.current;
    const plot = element?.getContext('2d');
    if (!plot || !element) return;
    const channels = Array.from({ length: clip.numberOfChannels }, (_, i) => clip.getChannelData(i));
    const draw = () => {
      const { clientWidth: width, clientHeight: height } = element;
      const scale = window.devicePixelRatio || 1;
      element.width = Math.round(width * scale);
      element.height = Math.round(height * scale);
      plot.scale(scale, scale);
      const style = getComputedStyle(element);
      plot.strokeStyle = style.color;
      plot.beginPath();
      for (let x = 0; x < width; x++) {
        const start = Math.floor((x * clip.length) / width);
        const end = Math.min(clip.length, Math.max(start + 1, Math.floor(((x + 1) * clip.length) / width)));
        let low = 0;
        let high = 0;
        for (const channel of channels)
          for (let i = start; i < end; i++) {
            low = Math.min(low, channel[i]);
            high = Math.max(high, channel[i]);
          }
        plot.moveTo(x, (1 - high) * height * 0.5);
        plot.lineTo(x, (1 - low) * height * 0.5 + 1);
      }
      plot.stroke();
    };
    const observer = new ResizeObserver(draw);
    observer.observe(element);
    return () => observer.disconnect();
  }, [clip]);
  return (
    <div className="sample-waveform-wrap" ref={container}>
      <canvas
        className="sample-waveform"
        ref={canvas}
        aria-label="Форма сигнала. Цветом показан выбранный отрезок."
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          seek(Math.max(bounds[0], Math.min(bounds[1], ((event.clientX - rect.left) / rect.width) * clip.duration)));
        }}
      />
      <div
        className="sample-trim-selection"
        style={{
          left: `${(100 * bounds[0]) / clip.duration}%`,
          width: `${(100 * (bounds[1] - bounds[0])) / clip.duration}%`,
        }}
      />
      {([0, 1] as const).map((index) => (
        <button
          type="button"
          key={index}
          className="sample-trim-handle"
          aria-label={index === 0 ? 'Ручка начала семпла' : 'Ручка конца семпла'}
          style={{ left: `${(100 * bounds[index]) / clip.duration}%` }}
          onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
          onPointerMove={(event) => {
            const rect = container.current?.getBoundingClientRect();
            if (!rect || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
            trim(index, ((event.clientX - rect.left) / rect.width) * clip.duration);
          }}
          onKeyDown={(event) => {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            event.preventDefault();
            event.stopPropagation();
            trim(index, bounds[index] + (event.key === 'ArrowLeft' ? -0.01 : 0.01));
          }}
        />
      ))}
    </div>
  );
}
