import { useState, type ReactNode } from 'react'

export function BarChart({ labels, values, format, height = 200 }: { labels: string[]; values: number[]; format: (v: number) => string; height?: number }): ReactNode {
  const [hover, setHover] = useState<number | null>(null)
  const max = Math.max(1, ...values)
  const n = Math.max(1, values.length)
  const w = 100 / n
  const labelEvery = Math.ceil(n / 8)

  return (
    <div className="chart" style={{ height: height + 28 }}>
      <svg viewBox={`0 0 100 ${height}`} preserveAspectRatio="none" width="100%" height={height}>
        <defs>
          <linearGradient id="bar" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#a78bfa" />
            <stop offset="100%" stopColor="#6d28d9" stopOpacity="0.6" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1="0" x2="100" y1={height * f} y2={height * f} className="chart-grid" vectorEffect="non-scaling-stroke" />
        ))}
        {values.map((v, i) => {
          const h = Math.max(v > 0 ? 2 : 0, (v / max) * (height - 8))
          return (
            <rect
              key={i}
              x={i * w + w * 0.15}
              width={w * 0.7}
              y={height - h}
              height={h}
              rx={0.6}
              fill={hover === i ? '#7bb6f5' : 'url(#bar)'}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover(null)}
            />
          )
        })}
      </svg>
      <div className="chart-labels">
        {labels.map((l, i) => (
          <span key={i} style={{ width: `${w}%` }}>
            {i % labelEvery === 0 ? l : ''}
          </span>
        ))}
      </div>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${Math.min(85, Math.max(5, (hover + 0.5) * w))}%` }}>
          <b>{format(values[hover])}</b>
          <span className="muted small">{labels[hover]}</span>
        </div>
      )}
    </div>
  )
}
