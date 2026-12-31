import { CircleCheck, Copy, ExternalLink, Plus, ScanSearch, ShieldAlert, ShieldCheck, Trash2, Zap } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { MAX_SESSIONS } from '../../../shared/proxyString'
import type { ProxyProfile, ProxySession, SessionCheck } from '../../../shared/types'
import { api } from '../api'
import { Badge, Button, Callout, Flag, Modal, Spinner, useConfirm } from '../components/ui'
import { useApp } from '../state'

/** Results survive closing the window; they describe the IP, which stays put for the session's TTL. */
const checks = new Map<string, SessionCheck>()
const keyOf = (profileId: string, sid: string): string => `${profileId}:${sid}`

const CHECK_CONCURRENCY = 3

export function SessionsModal({ profile: p, onClose }: { profile: ProxyProfile; onClose: () => void }): ReactNode {
  const { setProfiles, run, toast } = useApp()
  const [sessions, setSessions] = useState<ProxySession[] | null>(null)
  const [results, setResults] = useState<Record<string, SessionCheck>>(() =>
    Object.fromEntries([...checks].filter(([k]) => k.startsWith(`${p.id}:`)).map(([k, v]) => [k.slice(p.id.length + 1), v]))
  )
  const [checking, setChecking] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [addCount, setAddCount] = useState(3)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const confirm = useConfirm()

  const load = async (): Promise<void> => {
    const list = await run(() => api.profileSessions(p.id))
    if (!list) return
    setSessions(list)
    setSelected((sel) => new Set(list.filter((s) => sel.has(s.sid)).map((s) => s.sid)))
  }

  useEffect(() => {
    void load()
  }, [p.sid, p.sessions?.join(',')])

  const apply = (list: ProxyProfile[] | undefined): void => {
    if (list) setProfiles(list)
  }

  const check = async (sid: string): Promise<void> => {
    setChecking((s) => new Set(s).add(sid))
    try {
      const r = await api.checkSession(p.id, sid)
      checks.set(keyOf(p.id, sid), r)
      setResults((m) => ({ ...m, [sid]: r }))
    } catch (e) {
      toast('error', e instanceof Error ? e.message : String(e))
    } finally {
      setChecking((s) => {
        const next = new Set(s)
        next.delete(sid)
        return next
      })
    }
  }

  const checkMany = async (sids: string[]): Promise<void> => {
    const queue = sids.filter((sid) => !checking.has(sid))
    const worker = async (): Promise<void> => {
      for (let sid = queue.shift(); sid; sid = queue.shift()) await check(sid)
    }
    await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker))
  }

  const add = async (): Promise<void> => {
    setBusy('add')
    apply(await run(() => api.addSessions(p.id, addCount), addCount === 1 ? 'Session added' : `${addCount} sessions added`))
    setBusy(null)
  }

  const use = async (sid: string): Promise<void> => {
    setBusy(sid)
    apply(await run(() => api.useSession(p.id, sid), 'Switched. Apps on this proxy are reconnecting on the new IP.'))
    setBusy(null)
  }

  const remove = async (sids: string[], ok?: string): Promise<void> => {
    setBusy(sids.length === 1 ? sids[0] : 'bulk')
    const list = await run(() => api.removeSessions(p.id, sids), ok)
    if (list) {
      for (const sid of sids) checks.delete(keyOf(p.id, sid))
      setResults((m) => Object.fromEntries(Object.entries(m).filter(([sid]) => !sids.includes(sid))))
      setSelected((sel) => new Set([...sel].filter((sid) => !sids.includes(sid))))
      apply(list)
    }
    setBusy(null)
  }

  const copy = async (text: string, what: string): Promise<void> => {
    await api.copyText(text)
    toast('success', `${what} copied to clipboard`)
  }

  const count = sessions?.length ?? 0
  const listedSids = (sessions ?? []).filter((s) => results[s.sid]?.blacklisted).map((s) => s.sid)
  const active = sessions?.find((s) => s.active)
  const activeListed = active && results[active.sid]?.blacklisted

  const picked = (sessions ?? []).filter((s) => selected.has(s.sid))
  const removable = picked.filter((s) => !s.active)
  const allSelected = count > 0 && picked.length === count

  const toggle = (sid: string): void =>
    setSelected((sel) => {
      const next = new Set(sel)
      if (!next.delete(sid)) next.add(sid)
      return next
    })

  const removeSelected = async (): Promise<void> => {
    const n = removable.length
    const ok = await confirm({
      title: `Delete ${n} ${n === 1 ? 'session' : 'sessions'}?`,
      message: `They're removed from ${p.name}.${picked.length > n ? ' The active session is kept, since your apps use it.' : ''}`,
      confirmLabel: 'Delete',
      danger: true
    })
    if (ok) await remove(removable.map((s) => s.sid), `${n} ${n === 1 ? 'session' : 'sessions'} deleted`)
  }

  return (
    <Modal title={`Sessions · ${p.name}`} onClose={onClose} width={940}>
      <div className="stack">
        <p className="muted small">
          Each session is a separate IP from this same setup. Copy them into other tools, check which ones are blacklisted, and make a clean one active. Apps using this proxy
          switch to the active session immediately.
        </p>

        {activeListed && (
          <Callout tone="warn">
            The active session's IP is blacklisted. Make a clean session active, and every app on this proxy moves to it right away.
          </Callout>
        )}

        <div className="row between wrap gap-sm">
          <div className="row gap-xs">
            <select className="input input-sm" value={addCount} onChange={(e) => setAddCount(Number(e.target.value))} aria-label="How many sessions to add">
              {[1, 3, 5, 10, 20].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <Button size="sm" icon={<Plus size={14} />} loading={busy === 'add'} disabled={count >= MAX_SESSIONS} onClick={() => void add()}>
              Add {addCount === 1 ? 'session' : 'sessions'}
            </Button>
            <span className="muted small">
              {count} of {MAX_SESSIONS}
            </span>
          </div>
          <div className="row gap-xs">
            {listedSids.length > 0 && (
              <button className="badge-btn" title="Select the blacklisted sessions" onClick={() => setSelected(new Set(listedSids))}>
                <Badge tone="red">{listedSids.length} blacklisted</Badge>
              </button>
            )}
            <Button size="sm" icon={<ScanSearch size={14} />} loading={checking.size > 0} disabled={!count} onClick={() => void checkMany((sessions ?? []).map((s) => s.sid))}>
              Check all on whoer.to
            </Button>
            <Button size="sm" icon={<Copy size={14} />} disabled={!count} onClick={() => void copy(sessions!.map((s) => s.hostPort).join('\n'), `${count} proxies`)}>
              Copy all
            </Button>
          </div>
        </div>

        {!sessions ? (
          <div className="row gap-sm muted">
            <Spinner size={16} /> Loading sessions…
          </div>
        ) : (
          <>
            {count > 0 && (
              <div className={`session-bulk ${picked.length ? 'has-selection' : ''}`}>
                <label className="session-select" title={allSelected ? 'Clear selection' : 'Select all'}>
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = picked.length > 0 && !allSelected
                    }}
                    onChange={() => setSelected(allSelected ? new Set() : new Set(sessions.map((s) => s.sid)))}
                  />
                  <span className="small">{picked.length ? `${picked.length} selected` : 'Select all'}</span>
                </label>
                {picked.length > 0 && (
                  <div className="row gap-xs">
                    <Button
                      size="sm"
                      icon={<ScanSearch size={14} />}
                      loading={picked.some((s) => checking.has(s.sid))}
                      onClick={() => void checkMany(picked.map((s) => s.sid))}
                    >
                      Check on whoer.to
                    </Button>
                    <Button size="sm" icon={<Copy size={14} />} onClick={() => void copy(picked.map((s) => s.hostPort).join('\n'), `${picked.length} ${picked.length === 1 ? 'proxy' : 'proxies'}`)}>
                      Copy
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      icon={<Trash2 size={14} />}
                      loading={busy === 'bulk'}
                      disabled={!removable.length}
                      title={removable.length ? undefined : 'The active session can’t be deleted'}
                      onClick={() => void removeSelected()}
                    >
                      Delete{removable.length ? ` ${removable.length}` : ''}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                      Clear
                    </Button>
                  </div>
                )}
              </div>
            )}
            <div className="session-list">
              {sessions.map((s) => (
                <SessionRow
                  key={s.sid}
                  session={s}
                  result={results[s.sid]}
                  checking={checking.has(s.sid)}
                  busy={busy === s.sid}
                  selected={selected.has(s.sid)}
                  onSelect={() => toggle(s.sid)}
                  onCheck={() => void check(s.sid)}
                  onUse={() => void use(s.sid)}
                  onRemove={() => void remove([s.sid])}
                  onCopy={() => void copy(s.hostPort, 'Proxy')}
                />
              ))}
            </div>
          </>
        )}

        <p className="muted small">
          Checks load whoer.to through each session, so they report the exact IP that session's apps get, including whether Spamhaus lists it. A sticky session keeps its IP
          for the proxy's "Keep the same IP" time; after that it may get a new one, so check again before relying on an old result.
        </p>
      </div>
    </Modal>
  )
}

function SessionRow({
  session: s,
  result: r,
  checking,
  busy,
  selected,
  onSelect,
  onCheck,
  onUse,
  onRemove,
  onCopy
}: {
  session: ProxySession
  result?: SessionCheck
  checking: boolean
  busy: boolean
  selected: boolean
  onSelect: () => void
  onCheck: () => void
  onUse: () => void
  onRemove: () => void
  onCopy: () => void
}): ReactNode {
  const { toast } = useApp()
  return (
    <div className={`session-row ${s.active ? 'active' : ''} ${r?.blacklisted ? 'listed' : ''} ${selected ? 'selected' : ''}`}>
      <label className="session-select" title={selected ? 'Deselect' : 'Select'}>
        <input type="checkbox" checked={selected} onChange={onSelect} aria-label={`Select session ${s.sid}`} />
      </label>
      <div className="session-id">
        <span className="mono">{s.sid}</span>
        {s.active && (
          <Badge tone="purple" dot>
            Active
          </Badge>
        )}
      </div>

      <button className="session-string mono" title={`${s.hostPort}\nClick to copy`} onClick={onCopy}>
        {s.hostPort}
      </button>

      <div className="session-check">
        {checking ? (
          <span className="row gap-xs muted small">
            <Spinner size={14} /> Checking…
          </span>
        ) : r?.ok ? (
          <>
            <div className="row gap-xs">
              {r.blacklisted === true ? (
                <Badge tone="red">
                  <ShieldAlert size={12} /> Blacklisted
                </Badge>
              ) : r.blacklisted === false ? (
                <Badge tone="green">
                  <ShieldCheck size={12} /> Clean
                </Badge>
              ) : (
                <Badge tone="amber">Unknown</Badge>
              )}
              <span className="mono small">{r.ip}</span>
            </div>
            <div className="muted small ellipsis" title={[r.isp, r.blacklistNote && `Spamhaus: ${r.blacklistNote}`].filter(Boolean).join('\n')}>
              {r.country && <Flag code={r.country} />} {[r.city, r.isp].filter(Boolean).join(' · ')}
            </div>
          </>
        ) : r ? (
          <span className="small text-red" title={r.error ?? ''}>
            {r.error}
          </span>
        ) : (
          <span className="muted small">Not checked</span>
        )}
      </div>

      <div className="session-actions">
        <button className="icon-btn sm" title="Check on whoer.to" onClick={onCheck} disabled={checking}>
          <ScanSearch size={15} />
        </button>
        <button
          className="icon-btn sm"
          title={r?.ip ? `Open the full whoer.to report for ${r.ip}` : 'Check the session first to know its IP'}
          disabled={!r?.ip}
          onClick={() => r?.ip && void api.openExternal(`https://whoer.to/check?host=${encodeURIComponent(r.ip)}`)}
        >
          <ExternalLink size={15} />
        </button>
        {s.active ? (
          <span className="session-active-mark" title="Apps on this proxy use this session">
            <CircleCheck size={15} />
          </span>
        ) : (
          <Button size="sm" variant={r?.blacklisted === false ? 'primary' : 'secondary'} icon={<Zap size={13} />} loading={busy} onClick={onUse}>
            Use
          </Button>
        )}
        <button
          className="icon-btn sm danger"
          title={s.active ? 'Your apps use this session' : 'Remove session'}
          disabled={s.active || busy}
          onClick={() => (s.active ? toast('info', 'Make another session active first.') : onRemove())}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  )
}
