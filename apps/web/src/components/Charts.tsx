import { useState } from "react";

/**
 * Single-series column chart: thin bars, rounded data-ends on the baseline side up,
 * recessive grid, hover tooltip, last bar emphasised. One series needs no legend;
 * the panel title names it.
 */
export function ColumnChart({
  data,
  format,
  tickFormat,
  height = 200,
  highlightLast = true,
}: {
  data: { label: string; value: number }[];
  format: (v: number) => string;
  tickFormat: (v: number) => string;
  height?: number;
  highlightLast?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640;
  const H = height;
  const pad = { t: 12, r: 8, b: 24, l: 52 };
  const max = Math.max(...data.map((d) => d.value)) || 1;
  const niceMax = niceCeil(max);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => f * niceMax);
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const step = iw / data.length;
  const bw = Math.min(28, step * 0.62);
  const y = (v: number) => pad.t + ih - (v / niceMax) * ih;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Column chart">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="#e3e9e5" strokeWidth={1} />
            <text x={pad.l - 8} y={y(t) + 4} textAnchor="end" fontSize="11" fill="#56625b" className="tabular">
              {tickFormat(t)}
            </text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + i * step + (step - bw) / 2;
          const h = Math.max(2, (d.value / niceMax) * ih);
          const last = highlightLast && i === data.length - 1;
          const r = Math.min(4, bw / 2);
          const top = pad.t + ih - h;
          return (
            <g key={d.label + i}>
              <path
                d={`M${x},${pad.t + ih} V${top + r} Q${x},${top} ${x + r},${top} H${x + bw - r} Q${x + bw},${top} ${x + bw},${top + r} V${pad.t + ih} Z`}
                fill={last ? "#0f6b4f" : hover === i ? "#23845f" : "#78c09f"}
              />
              {(i % Math.ceil(data.length / 7) === 0 || i === data.length - 1) && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" fontSize="11" fill="#56625b">
                  {d.label}
                </text>
              )}
              <rect
                x={pad.l + i * step}
                y={pad.t}
                width={step}
                height={ih}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 rounded-lg bg-ink-900 px-2.5 py-1.5 text-xs text-white shadow-lg"
          style={{ left: `${((pad.l + hover * step + step / 2) / W) * 100}%`, top: 0 }}
        >
          <div className="text-ink-300">{data[hover].label}</div>
          <div className="font-semibold tabular">{format(data[hover].value)}</div>
        </div>
      )}
    </div>
  );
}

/** Horizontal bar list with labels and values in text ink; bar carries magnitude only. */
export function BarList({ rows, format }: { rows: { label: string; value: number; sub?: string }[]; format: (v: number) => string }) {
  const max = Math.max(...rows.map((r) => r.value)) || 1;
  return (
    <ul className="grid gap-3">
      {rows.map((r) => (
        <li key={r.label} className="grid gap-1" title={`${r.label}: ${format(r.value)}`}>
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium truncate">{r.label}</span>
            <span className="tabular text-ink-700 whitespace-nowrap">
              {format(r.value)} {r.sub && <span className="text-ink-500 text-xs">· {r.sub}</span>}
            </span>
          </div>
          <div className="h-2 rounded-full bg-ink-100">
            <div className="h-2 rounded-full bg-brand-500" style={{ width: `${(r.value / max) * 100}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function niceCeil(v: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / p;
  const nice = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return nice * p;
}
