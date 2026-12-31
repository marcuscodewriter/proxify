import { ChevronDown, Loader2, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'

export interface Option {
  value: string
  label: string
  prefix?: ReactNode
  hint?: string
}

export function SearchSelect({
  value,
  onChange,
  options,
  placeholder = 'Any',
  loading,
  disabled,
  allowClear = true
}: {
  value: string
  onChange: (v: string) => void
  options: Option[]
  placeholder?: string
  loading?: boolean
  disabled?: boolean
  allowClear?: boolean
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const ref = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const selected = options.find((o) => o.value === value)
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = q ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q)) : options
    return list.slice(0, 300)
  }, [options, query])

  useEffect(() => {
    if (!open) return
    const onDoc = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [open])

  const pick = (v: string): void => {
    onChange(v)
    setOpen(false)
    setQuery('')
  }

  return (
    <div className={`sselect ${disabled ? 'disabled' : ''}`} ref={ref}>
      <button
        type="button"
        className="sselect-trigger input"
        disabled={disabled}
        onClick={() => {
          setOpen((o) => !o)
          setCursor(0)
          setTimeout(() => inputRef.current?.focus(), 0)
        }}
      >
        {selected ? (
          <span className="row gap-sm">
            {selected.prefix}
            {selected.label}
          </span>
        ) : value ? (
          <span>{value}</span>
        ) : (
          <span className="muted">{placeholder}</span>
        )}
        <span className="row gap-xs">
          {loading && <Loader2 size={14} className="spin muted" />}
          {allowClear && value && !disabled && (
            <span
              className="sselect-clear"
              onClick={(e) => {
                e.stopPropagation()
                onChange('')
              }}
            >
              <X size={14} />
            </span>
          )}
          <ChevronDown size={16} className="muted" />
        </span>
      </button>
      {open && (
        <div className="sselect-pop">
          <input
            ref={inputRef}
            className="input"
            placeholder="Search…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') setCursor((c) => Math.min(filtered.length - 1, c + 1))
              else if (e.key === 'ArrowUp') setCursor((c) => Math.max(0, c - 1))
              else if (e.key === 'Enter' && filtered[cursor]) pick(filtered[cursor].value)
              else if (e.key === 'Escape') setOpen(false)
            }}
          />
          <div className="sselect-list">
            {allowClear && (
              <div className={`sselect-item ${!value ? 'selected' : ''}`} onMouseDown={() => pick('')}>
                <span className="muted">{placeholder}</span>
              </div>
            )}
            {filtered.map((o, i) => (
              <div
                key={o.value}
                className={`sselect-item ${o.value === value ? 'selected' : ''} ${i === cursor ? 'cursor' : ''}`}
                onMouseEnter={() => setCursor(i)}
                onMouseDown={() => pick(o.value)}
              >
                <span className="row gap-sm">
                  {o.prefix}
                  {o.label}
                </span>
                {o.hint && <span className="muted small">{o.hint}</span>}
              </div>
            ))}
            {!filtered.length && !loading && <div className="sselect-empty muted">No matches</div>}
          </div>
        </div>
      )}
    </div>
  )
}
