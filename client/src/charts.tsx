import { useMemo, useRef, useState } from 'react';

// Hand-rolled SVG charts. Palette pairs are validator-checked (see styles.css):
// trend series use the categorical pair; status semantics use the reserved
// ok/warn/breach tokens and always ship a text label (never color-alone).

const W = 640;

function niceMax(v: number): number {
  if (v <= 5) return 5;
  const pow = 10 ** Math.floor(Math.log10(v));
  const n = v / pow;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * pow;
}

export interface TrendPoint { day: string; created: number; resolved: number }

/** Two-series daily line chart with crosshair + tooltip. One y-axis. */
export function TrendChart({ data, height = 190 }: { data: TrendPoint[]; height?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const padL = 34, padR = 64, padT = 12, padB = 24;
  const plotW = W - padL - padR;
  const plotH = height - padT - padB;

  const max = useMemo(() => niceMax(Math.max(1, ...data.map((d) => Math.max(d.created, d.resolved)))), [data]);
  const x = (i: number) => padL + (data.length <= 1 ? plotW / 2 : (i / (data.length - 1)) * plotW);
  const y = (v: number) => padT + plotH - (v / max) * plotH;

  const line = (key: 'created' | 'resolved') =>
    data.map((d, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(d[key]).toFixed(1)}`).join(' ');

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
  const last = data.length - 1;
  const hoverPt = hover !== null ? data[hover] : null;

  function onMove(e: React.MouseEvent<SVGSVGElement>) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || data.length === 0) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.round(((px - padL) / plotW) * (data.length - 1));
    setHover(Math.max(0, Math.min(last, i)));
  }

  if (data.length === 0) return <p className="text-muted small">No trend data in this range.</p>;
  const lastPt = data[last]!;

  return (
    <div style={{ position: 'relative' }}>
      <svg ref={svgRef} viewBox={`0 0 ${W} ${height}`} width="100%" height={height} role="img"
        aria-label={`Incident trend, last ${data.length} days. Latest: ${lastPt.created} created, ${lastPt.resolved} resolved.`}
        onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} y1={y(t)} x2={W - padR} y2={y(t)} stroke="var(--chart-grid)" strokeWidth={1} />
            <text x={padL - 6} y={y(t) + 3.5} textAnchor="end" fontSize={10} fill="var(--muted)">{t}</text>
          </g>
        ))}
        {/* x labels: first, middle, last */}
        {[0, Math.floor(last / 2), last].map((i) => (
          <text key={i} x={x(i)} y={height - 6} textAnchor="middle" fontSize={10} fill="var(--muted)">
            {data[i]?.day.slice(5)}
          </text>
        ))}
        <path d={line('created')} fill="none" stroke="var(--chart-created)" strokeWidth={2} strokeLinejoin="round" />
        <path d={line('resolved')} fill="none" stroke="var(--chart-resolved)" strokeWidth={2} strokeLinejoin="round" />
        {/* direct end labels — the two series terminate well apart */}
        <text x={W - padR + 6} y={y(lastPt.created) + 3.5} fontSize={10.5} fill="var(--chart-created)" fontWeight={700}>created</text>
        <text x={W - padR + 6} y={y(lastPt.resolved) + 3.5} fontSize={10.5} fill="var(--chart-resolved)" fontWeight={700}>resolved</text>
        {hover !== null && data[hover] && (
          <g>
            <line x1={x(hover)} y1={padT} x2={x(hover)} y2={padT + plotH} stroke="var(--muted)" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={x(hover)} cy={y(data[hover]!.created)} r={4} fill="var(--chart-created)" stroke="var(--panel)" strokeWidth={2} />
            <circle cx={x(hover)} cy={y(data[hover]!.resolved)} r={4} fill="var(--chart-resolved)" stroke="var(--panel)" strokeWidth={2} />
          </g>
        )}
      </svg>
      {hoverPt && (
        <div className="toast" style={{ position: 'absolute', top: 4, left: Math.min(80, (x(hover!) / W) * 100 + 8) + '%' }} role="status">
          <strong>{hoverPt.day}</strong>
          <div className="small" style={{ color: 'var(--chart-created)' }}>created: {hoverPt.created}</div>
          <div className="small" style={{ color: 'var(--chart-resolved)' }}>resolved: {hoverPt.resolved}</div>
        </div>
      )}
    </div>
  );
}

/** Horizontal magnitude bars, single hue, direct value labels. */
export function HBars({ items, unit = '' }: {
  items: { label: string; value: number; color?: string }[];
  unit?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  if (items.length === 0) return <p className="text-muted small">Nothing to show.</p>;
  return (
    <div>
      {items.map((it) => (
        <div className="bar-row" key={it.label}>
          <span className="text-dim" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{it.label}</span>
          <span className="bar-track">
            <span className="bar-fill" style={{ width: `${(it.value / max) * 100}%`, background: it.color ?? 'var(--accent)' }} />
          </span>
          <span className="num mono right">{it.value}{unit}</span>
        </div>
      ))}
    </div>
  );
}

/** Labeled stacked bar for compliance splits (status palette + text labels). */
export function StackBar({ segments, caption }: {
  segments: { label: string; value: number; tone: 'ok' | 'warn' | 'breach' | 'neutral' }[];
  caption: string;
}) {
  const total = segments.reduce((s, x) => s + x.value, 0);
  const toneVar: Record<string, string> = { ok: 'var(--ok)', warn: 'var(--warn)', breach: 'var(--breach)', neutral: 'var(--border-strong)' };
  return (
    <div>
      <div style={{ display: 'flex', height: 14, borderRadius: 7, overflow: 'hidden', gap: total > 0 ? 2 : 0 }}
        role="img" aria-label={`${caption}: ${segments.map((s) => `${s.label} ${s.value}`).join(', ')}`}>
        {total === 0 && <div style={{ flex: 1, background: 'var(--panel-2)' }} />}
        {segments.filter((s) => s.value > 0).map((s) => (
          <div key={s.label} style={{ flex: s.value, background: toneVar[s.tone] }} title={`${s.label}: ${s.value}`} />
        ))}
      </div>
      <div className="flex wrap mt-1" style={{ gap: 12 }}>
        {segments.map((s) => (
          <span className="small text-dim flex" key={s.label} style={{ gap: 5 }}>
            <span style={{ width: 8, height: 8, borderRadius: 2, background: toneVar[s.tone], display: 'inline-block' }} />
            {s.label} <strong className="mono">{s.value}</strong>
          </span>
        ))}
      </div>
    </div>
  );
}