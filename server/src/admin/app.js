// Proxify admin page. The token stays in this tab only (sessionStorage) and is sent as a Bearer header.
;(() => {
  const GB = 1024 ** 3
  const root = document.getElementById('app')
  let token = sessionStorage.getItem('pfy-admin') || ''
  let query = ''
  let users = []
  let total = 0
  let selected = null

  /** Builds DOM without innerHTML, so customer data can never inject markup. */
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
      else if (k === 'class') el.className = v
      else el.setAttribute(k, v === true ? '' : v)
    }
    for (const c of children.flat()) if (c != null && c !== false) el.append(c instanceof Node ? c : String(c))
    return el
  }

  const bytes = (n) => (n == null ? '—' : n >= GB ? `${(n / GB).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(0)} MB`)
  const date = (t) => (t ? new Date(t).toLocaleString() : '—')
  const badge = (text, tone) => h('span', { class: `badge ${tone || ''}` }, text)

  function toast(text) {
    const t = h('div', { class: 'toast' }, text)
    document.body.append(t)
    setTimeout(() => t.remove(), 3500)
  }

  async function api(method, path, body) {
    const res = await fetch(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    })
    const data = await res.json().catch(() => ({}))
    if (res.status === 401) {
      signOut('That token was not accepted.')
      throw new Error('Unauthorized')
    }
    if (!res.ok) throw new Error(data?.error?.message || `Error ${res.status}`)
    return data
  }

  function signOut(message) {
    token = ''
    sessionStorage.removeItem('pfy-admin')
    renderLogin(message)
  }

  function renderLogin(message) {
    const input = h('input', { type: 'password', placeholder: 'ADMIN_TOKEN', autocomplete: 'off', style: 'width:100%' })
    const form = h(
      'form',
      {
        onsubmit: (e) => {
          e.preventDefault()
          token = input.value.trim()
          sessionStorage.setItem('pfy-admin', token)
          void start()
        }
      },
      h('div', { class: 'card login' }, h('h2', {}, 'Proxify admin'), h('p', { class: 'muted' }, 'Enter the ADMIN_TOKEN set on the server.'), input, h('p', {}), h('button', { class: 'primary', type: 'submit' }, 'Sign in'), message ? h('p', { class: 'error' }, message) : null)
    )
    root.replaceChildren(form)
    input.focus()
  }

  async function start() {
    try {
      const overview = await api('GET', '/v1/admin/overview')
      renderShell(overview)
      await search('')
    } catch (e) {
      if (token) renderLogin(e.message)
    }
  }

  function renderShell(o) {
    const b = o.backup || {}
    const backupText = !b.configured
      ? 'Off (set BACKUP_S3_*)'
      : b.lastErrorAt && (!b.lastSuccessAt || b.lastErrorAt > b.lastSuccessAt)
        ? `Failing: ${b.lastError}`
        : b.lastSuccessAt
          ? `Last ${date(b.lastSuccessAt)}`
          : 'None yet'
    const backupBtn = h('button', { disabled: !b.configured }, 'Back up now')
    backupBtn.addEventListener('click', async () => {
      backupBtn.disabled = true
      backupBtn.textContent = 'Backing up…'
      try {
        const r = await api('POST', '/v1/admin/backup')
        toast(`Uploaded ${r.key} (${bytes(r.bytes)})`)
        renderShell(await api('GET', '/v1/admin/overview'))
        renderList()
        if (selected) void open(selected)
      } catch (e) {
        toast(e.message)
        backupBtn.disabled = false
        backupBtn.textContent = 'Back up now'
      }
    })
    const searchInput = h('input', { placeholder: 'Search email, account id, Stripe customer or proxy username', value: query, style: 'flex:1;min-width:260px' })
    let timer
    searchInput.addEventListener('input', () => {
      clearTimeout(timer)
      timer = setTimeout(() => void search(searchInput.value), 250)
    })
    root.replaceChildren(
      h('header', {}, h('b', {}, 'Proxify admin'), h('button', { onclick: () => signOut() }, 'Sign out')),
      h(
        'main',
        {},
        h(
          'div',
          { class: 'stats' },
          stat('Customers', o.users),
          stat('Active subscriptions', o.activeSubscriptions),
          stat('Traffic allocated', bytes(o.allocatedBytes)),
          stat('Provider balance', bytes(o.providerBalanceBytes), o.providerBalanceBytes != null && o.providerBalanceBytes < o.allocatedBytes ? 'bad' : ''),
          h('div', { class: 'card stat' }, h('span', { class: 'muted small' }, 'Off-site backups'), h('b', { class: 'small', style: 'font-size:13px' }, backupText), backupBtn)
        ),
        h('div', { class: 'grid' }, h('div', { class: 'card' }, h('div', { class: 'row', style: 'margin-bottom:12px' }, searchInput), h('div', { id: 'list' })), h('div', { class: 'card', id: 'detail' }, h('p', { class: 'muted' }, 'Select a customer.')))
      )
    )
  }

  function stat(label, value, tone) {
    return h('div', { class: 'card stat' }, h('span', { class: 'muted small' }, label), h('b', { style: tone === 'bad' ? 'color:var(--bad)' : '' }, value ?? '—'))
  }

  async function search(q, more = false) {
    query = q
    const r = await api('GET', `/v1/admin/users?q=${encodeURIComponent(q)}&offset=${more ? users.length : 0}`)
    users = more ? users.concat(r.users) : r.users
    total = r.total
    renderList()
  }

  function flags(u) {
    return [
      u.bannedAt ? badge('Banned', 'bad') : null,
      !u.emailVerified ? badge('Unverified', 'warn') : null,
      u.planStatus === 'active' ? badge(u.planName || u.planId, 'ok') : u.planStatus !== 'none' ? badge(u.planStatus.replace('_', ' '), 'warn') : null,
      u.paygBytes > 0 ? badge(`PAYG ${bytes(u.paygBytes)}`) : null
    ]
  }

  function renderList() {
    const list = document.getElementById('list')
    if (!list) return
    const rows = users.map((u) =>
      h('tr', { class: selected === u.id ? 'sel' : '', onclick: () => void open(u.id) }, h('td', {}, h('div', {}, u.email), h('div', { class: 'muted small' }, u.name || '')), h('td', {}, flags(u)), h('td', { class: 'muted small' }, date(u.createdAt)))
    )
    list.replaceChildren(
      h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Customer'), h('th', {}, 'Status'), h('th', {}, 'Joined'))), h('tbody', {}, rows)),
      h('div', { class: 'row', style: 'margin-top:10px' }, h('span', { class: 'muted small' }, `${users.length} of ${total}`), users.length < total ? h('button', { onclick: () => void search(query, true) }, 'Load more') : null)
    )
  }

  async function open(id) {
    selected = id
    renderList()
    const detail = document.getElementById('detail')
    detail.replaceChildren(h('p', { class: 'muted' }, 'Loading…'))
    try {
      renderDetail(await api('GET', `/v1/admin/users/${encodeURIComponent(id)}`))
    } catch (e) {
      detail.replaceChildren(h('p', { class: 'error' }, e.message))
    }
  }

  /** A one-field form whose submit runs `fn(value)`, then reloads the customer. */
  function actionForm(placeholder, label, fn, opts = {}) {
    const input = h('input', { placeholder, type: opts.type || 'text', step: opts.step })
    const btn = h('button', { type: 'submit', class: opts.danger ? 'danger' : '' }, label)
    return h(
      'form',
      {
        onsubmit: async (e) => {
          e.preventDefault()
          if (opts.confirm && !confirm(opts.confirm)) return
          btn.disabled = true
          try {
            await fn(input.value)
            input.value = ''
            await open(selected)
            await search(query)
          } catch (err) {
            toast(err.message)
          } finally {
            btn.disabled = false
          }
        }
      },
      input,
      btn
    )
  }

  function renderDetail(d) {
    const u = d.user
    const id = encodeURIComponent(u.id)
    const post = (path, body) => api('POST', `/v1/admin/users/${id}/${path}`, body)
    const button = (label, path, confirmText, cls) =>
      h(
        'button',
        {
          class: cls || '',
          onclick: async () => {
            if (confirmText && !confirm(confirmText)) return
            try {
              await post(path, {})
              toast('Done')
              await open(u.id)
              await search(query)
            } catch (e) {
              toast(e.message)
            }
          }
        },
        label
      )
    const t = d.traffic
    const creditNote = h('input', { placeholder: 'Note (optional), e.g. refund for outage' })
    document.getElementById('detail').replaceChildren(
      h('h2', {}, u.email, ' ', flags(u)),
      u.bannedAt ? h('p', { class: 'error' }, `Banned ${date(u.bannedAt)}: ${u.banReason}`) : null,
      d.reason ? h('p', { class: 'muted' }, `App shows: ${d.reason}`) : null,
      h(
        'dl',
        {},
        ...[
          ['Name', u.name || '—'],
          ['Account id', u.id],
          ['Joined', date(u.createdAt)],
          ['Sign-in', [u.hasPassword ? 'Password' : null, ...d.identities].filter(Boolean).join(', ') || '—'],
          ['Plan', u.planName ? `${u.planName} (${u.planStatus})${u.cancelAtPeriodEnd ? ', cancels at period end' : ''}` : u.planStatus],
          ['Renews / ends', date(u.periodEnd)],
          ['Traffic', t ? `${bytes(t.used)} used of ${bytes(t.limit)} · ${bytes(t.remaining)} left` : 'No proxy account yet'],
          ['Pay-as-you-go left', t ? bytes(t.paygRemaining) : bytes(u.paygBytes)],
          ['Proxy username', u.proxyUsername || '—'],
          ['Saved proxies', d.profiles],
          ['Terms', u.termsAcceptedAt ? `${u.termsVersion}, accepted ${date(u.termsAcceptedAt)}` : 'Not accepted yet'],
          ['Stripe', u.stripeCustomerId ? h('a', { href: `https://dashboard.stripe.com/customers/${encodeURIComponent(u.stripeCustomerId)}`, target: '_blank', rel: 'noreferrer' }, u.stripeCustomerId) : '—']
        ].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])
      ),
      h(
        'div',
        { class: 'actions' },
        h('h3', {}, 'Traffic'),
        h('p', { class: 'muted small' }, 'Adds pay-as-you-go GB that never expire. A negative number takes back unspent credit.'),
        actionForm('GB, e.g. 5 or -2', 'Adjust credit', (v) => post('credit', { gb: Number(v), note: creditNote.value }).then((r) => toast(`Changed by ${bytes(Math.abs(r.changedBytes))}${r.changedBytes < 0 ? ' (removed)' : ''}`)), { type: 'number', step: 'any' }),
        h('div', { class: 'row', style: 'margin-bottom:8px' }, creditNote),
        h('h3', {}, 'Account'),
        u.bannedAt
          ? button('Lift ban', 'unban', `Lift the ban on ${u.email}? They can sign in again and their proxies work through the app.`)
          : actionForm('Reason (kept in the log)', 'Ban', (reason) => post('ban', { reason }), {
              danger: true,
              confirm: `Ban ${u.email}? They are signed out everywhere and their proxy password is changed, so copied proxy strings stop working. Cancel their Stripe subscription separately if needed.`
            }),
        h('div', { class: 'row' }, !u.emailVerified ? button('Mark email verified', 'verify-email', `Mark ${u.email} as verified without a code?`) : null, button('Sign out everywhere', 'sign-out', `Sign ${u.email} out on every device?`))
      ),
      h('h3', {}, 'Admin log'),
      d.log.length ? h('ul', { class: 'log' }, d.log.map((l) => h('li', {}, h('b', {}, l.action), ' ', l.detail, h('div', { class: 'muted small' }, date(l.at))))) : h('p', { class: 'muted small' }, 'No admin actions yet.')
    )
  }

  if (token) void start()
  else renderLogin()
})()
