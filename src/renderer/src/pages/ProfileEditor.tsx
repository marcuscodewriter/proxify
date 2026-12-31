import { House, Smartphone, Trash2 } from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { generateSid, TTL_MAX, TTL_MIN } from '../../../shared/proxyString'
import type { IpFilter, LocationLevel, LocationOption, Protocol, ProxyKind, ProxyProfile, SessionMode } from '../../../shared/types'
import { api } from '../api'
import { SearchSelect, type Option } from '../components/SearchSelect'
import { Button, Field, Flag, Modal, Segmented, Toggle, useConfirm } from '../components/ui'
import { describeFilter, describeLocation, describeSession } from '../describe'
import { useApp } from '../state'
import { PROFILE_COLORS, uid } from '../util'

/** Free typing; the value is only clamped to the allowed range once the field loses focus. */
function TtlInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }): ReactNode {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = (): void => {
    const n = Math.round(Number(draft))
    const v = Number.isFinite(n) && draft.trim() !== '' ? Math.max(TTL_MIN, Math.min(TTL_MAX, n)) : value
    setDraft(String(v))
    if (v !== value) onCommit(v)
  }
  return (
    <input
      className="input mono narrow"
      inputMode="numeric"
      value={draft}
      title={`${TTL_MIN}–${TTL_MAX} seconds`}
      onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
    />
  )
}

export function blankProfile(): ProxyProfile {
  return {
    id: '',
    name: '',
    color: PROFILE_COLORS[Math.floor(Math.random() * PROFILE_COLORS.length)],
    kind: 'residential',
    protocol: 'http',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    country: '',
    region: '',
    city: '',
    zip: '',
    carrier: '',
    ipv4Only: false,
    session: 'sticky',
    ttlSeconds: 1800,
    sid: generateSid(),
    filter: 'quality'
  }
}

const TTL_PRESETS = [
  { label: '5 min', v: 300 },
  { label: '10 min', v: 600 },
  { label: '30 min', v: 1800 },
  { label: '1 hour', v: 3600 },
  { label: '6 hours', v: 21600 },
  { label: '24 hours', v: 86400 }
]

const SESSION_HELP: Record<SessionMode, string> = {
  rotating: 'A new IP for every connection. Best for scraping and price monitoring.',
  sticky: 'Keeps the same IP for the duration you choose. Best for logins and browsing.',
  no_rotation: 'Holds one IP for up to 7 days and never switches, even if it goes offline.'
}

const FILTER_OPTIONS: { value: IpFilter; label: string; hint: string }[] = [
  { value: 'quality', label: 'Quality (recommended)', hint: 'Cleanest IPs with the best reputation' },
  { value: 'quality_speed', label: 'Quality + Speed', hint: 'Clean IPs that are also fast' },
  { value: 'speed', label: 'Speed', hint: 'Fastest IPs' },
  { value: 'max_pool', label: 'Maximum pool size', hint: 'Every available IP, no filtering' }
]

function useLocations(level: LocationLevel, type: ProxyKind, scope: { country?: string; region?: string; city?: string }, enabled: boolean): { items: LocationOption[]; loading: boolean } {
  const [items, setItems] = useState<LocationOption[]>([])
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (!enabled) return setItems([])
    let cancelled = false
    setLoading(true)
    api
      .locations(level, { type, ...scope })
      .then((r) => !cancelled && setItems(r))
      .catch(() => !cancelled && setItems([]))
      .finally(() => !cancelled && setLoading(false))
    return () => {
      cancelled = true
    }
  }, [level, type, scope.country, scope.region, scope.city, enabled])
  return { items, loading }
}

const toOptions = (list: LocationOption[], withFlag = false): Option[] =>
  list.map((l) => ({ value: l.code, label: l.name || l.code, prefix: withFlag ? <Flag code={l.code} /> : undefined }))

export function ProfileEditor({ profile, onClose }: { profile: ProxyProfile; onClose: () => void }): ReactNode {
  const { setProfiles, run } = useApp()
  const confirm = useConfirm()
  const [p, setP] = useState<ProxyProfile>(profile)
  const [saving, setSaving] = useState(false)
  const [useZip, setUseZip] = useState(!!profile.zip)
  const isNew = !profile.id
  const set = <K extends keyof ProxyProfile>(k: K, v: ProxyProfile[K]): void => setP((d) => ({ ...d, [k]: v }))

  const countries = useLocations('countries', p.kind, {}, true)
  const regions = useLocations('regions', p.kind, { country: p.country }, !!p.country)
  const cities = useLocations('cities', p.kind, { country: p.country, region: p.region }, !!p.country)
  const carriers = useLocations('carriers', p.kind, { country: p.country, region: p.region, city: p.city }, !!p.country)

  const effective = { ...p, zip: useZip ? p.zip : '', region: useZip ? '' : p.region, city: useZip ? '' : p.city }
  const summary = [p.kind === 'mobile' ? 'Mobile' : 'Residential', describeLocation(effective), describeSession(effective), describeFilter(effective), p.protocol.toUpperCase()].filter(Boolean).join(' · ')
  const valid = useMemo(() => !!p.name.trim() && (!useZip || /^\d{5}$/.test(p.zip)), [p.name, p.zip, useZip])

  const save = async (): Promise<void> => {
    setSaving(true)
    const toSave: ProxyProfile = { ...effective, id: p.id || uid(), name: p.name.trim() }
    const list = await run(() => api.saveProfile(toSave), isNew ? `Proxy "${toSave.name}" created` : 'Proxy saved')
    setSaving(false)
    if (list) {
      setProfiles(list)
      onClose()
    }
  }

  const remove = async (): Promise<void> => {
    if (!(await confirm({ title: `Delete "${profile.name}"?`, message: 'Any application using it is switched off.', confirmLabel: 'Delete', danger: true }))) return
    const list = await run(() => api.deleteProfile(profile.id), 'Proxy deleted')
    if (list) {
      setProfiles(list)
      onClose()
    }
  }

  return (
    <Modal
      title={isNew ? 'New proxy' : `Edit "${profile.name}"`}
      onClose={onClose}
      width={760}
      footer={
        <>
          {!isNew && (
            <Button variant="danger" className="mr-auto" icon={<Trash2 size={16} />} onClick={() => void remove()}>
              Delete
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={!valid} loading={saving} onClick={() => void save()}>
            {isNew ? 'Create proxy' : 'Save changes'}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="grid-2">
          <Field label="Name">
            <input className="input" autoFocus value={p.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. US Sticky, Social accounts" />
          </Field>
          <Field label="Color">
            <div className="row gap-xs">
              {PROFILE_COLORS.map((c) => (
                <button key={c} type="button" className={`swatch ${p.color === c ? 'selected' : ''}`} style={{ background: c }} onClick={() => set('color', c)} aria-label={c} />
              ))}
            </div>
          </Field>
        </div>

        <Field label="Proxy type">
          <div className="type-cards two">
            {(
              [
                { v: 'residential', icon: <House size={20} />, t: 'Residential', d: 'Real home IPs in 190+ countries. Best for browsing, accounts and scraping.' },
                { v: 'mobile', icon: <Smartphone size={20} />, t: 'Mobile', d: '4G/5G carrier IPs with the highest trust. Uses the same traffic.' }
              ] as { v: ProxyKind; icon: ReactNode; t: string; d: string }[]
            ).map((o) => (
              <button key={o.v} type="button" className={`type-card ${p.kind === o.v ? 'selected' : ''}`} onClick={() => setP((d) => ({ ...d, kind: o.v, carrier: '' }))}>
                {o.icon}
                <b>{o.t}</b>
                <span className="muted small">{o.d}</span>
              </button>
            ))}
          </div>
        </Field>

        <div className="section-title">Location</div>
        <div className="grid-2">
          <Field label="Country">
            <SearchSelect
              value={p.country}
              onChange={(v) => setP((d) => ({ ...d, country: v, region: '', city: '', zip: '', carrier: '' }))}
              options={toOptions(countries.items, true)}
              loading={countries.loading}
              placeholder="Any country (random)"
            />
          </Field>
          <Field label="Carrier / ISP (optional)">
            <SearchSelect value={p.carrier} onChange={(v) => set('carrier', v)} options={toOptions(carriers.items)} loading={carriers.loading} disabled={!p.country} placeholder="Any carrier" />
          </Field>
        </div>
        {p.country && (
          <>
            {p.country === 'us' && (
              <div className="row gap-sm">
                <Toggle checked={useZip} onChange={setUseZip} label="Target by ZIP code" />
                <span className="small">Target by ZIP code instead of state and city</span>
              </div>
            )}
            {useZip && p.country === 'us' ? (
              <Field label="ZIP code">
                <input className="input mono" value={p.zip} onChange={(e) => set('zip', e.target.value.replace(/\D/g, '').slice(0, 5))} placeholder="90039" />
              </Field>
            ) : (
              <div className="grid-2">
                <Field label="Region / State">
                  <SearchSelect value={p.region} onChange={(v) => setP((d) => ({ ...d, region: v, city: '', carrier: '' }))} options={toOptions(regions.items)} loading={regions.loading} placeholder="Any region" />
                </Field>
                <Field label="City">
                  <SearchSelect value={p.city} onChange={(v) => set('city', v)} options={toOptions(cities.items)} loading={cities.loading} placeholder="Any city" />
                </Field>
              </div>
            )}
          </>
        )}

        <div className="section-title">Session</div>
        <Segmented<SessionMode>
          value={p.session}
          onChange={(v) => setP((d) => ({ ...d, session: v, sid: d.sid || generateSid() }))}
          options={[
            { value: 'rotating', label: 'Rotating' },
            { value: 'sticky', label: 'Sticky' },
            { value: 'no_rotation', label: 'No rotation' }
          ]}
        />
        <p className="muted small">{SESSION_HELP[p.session]}</p>
        {p.session === 'sticky' && (
          <Field label={`Keep the same IP for ${describeSession(p).replace('Sticky · ', '')}`}>
            <div className="row gap-sm wrap">
              {TTL_PRESETS.map((t) => (
                <button key={t.v} type="button" className={`chip-btn ${p.ttlSeconds === t.v ? 'selected' : ''}`} onClick={() => set('ttlSeconds', t.v)}>
                  {t.label}
                </button>
              ))}
              <TtlInput value={p.ttlSeconds} onCommit={(v) => set('ttlSeconds', v)} />
              <span className="muted small">seconds</span>
            </div>
          </Field>
        )}

        <div className="section-title">Connection</div>
        <div className="grid-2">
          <Field label="IP quality filter" hint={FILTER_OPTIONS.find((f) => f.value === p.filter)?.hint}>
            <select className="input" value={p.filter} onChange={(e) => set('filter', e.target.value as IpFilter)}>
              {FILTER_OPTIONS.map((f) => (
                <option key={f.value} value={f.value}>
                  {f.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Protocol" hint="How Proxify connects upstream. Your apps can use HTTP or SOCKS5 either way.">
            <Segmented<Protocol>
              value={p.protocol}
              onChange={(v) => set('protocol', v)}
              options={[
                { value: 'http', label: 'HTTP' },
                { value: 'socks5', label: 'SOCKS5' }
              ]}
            />
          </Field>
        </div>
        <div className="row gap-sm">
          <Toggle checked={p.ipv4Only} onChange={(v) => set('ipv4Only', v)} label="IPv4 only" />
          <span className="small">IPv4 addresses only (default mixes IPv4 and IPv6)</span>
        </div>

        <div className="preview">
          <div className="muted small">Summary</div>
          <div>{summary}</div>
        </div>
      </div>
    </Modal>
  )
}
