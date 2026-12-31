;(() => {
  const base = document.body.dataset.downloads || ''
  const ua = navigator.userAgent
  const os = /Windows/i.test(ua) ? 'windows' : /Mac OS X|Macintosh/i.test(ua) ? 'mac' : /Linux|X11/i.test(ua) ? 'linux' : ''
  const names = { windows: 'Windows', mac: 'macOS', linux: 'Linux' }
  document.getElementById('year').textContent = String(new Date().getFullYear())

  const links = document.querySelectorAll('[data-file]')
  if (base) {
    links.forEach((a) => a.setAttribute('href', base + a.dataset.file))
  } else {
    links.forEach((a) => a.classList.add('disabled'))
    document.getElementById('download-note').textContent = 'Downloads are coming soon.'
  }

  const card = os && document.querySelector(`.os[data-os="${os}"]`)
  if (card) {
    card.classList.add('current')
    const primary = document.getElementById('primary-download')
    primary.textContent = `Download for ${names[os]}`
    const first = card.querySelector('[data-file]')
    if (base && first) primary.setAttribute('href', first.getAttribute('href'))
    if (os === 'mac') document.getElementById('primary-note').textContent = 'Apple silicon build. Intel Macs: see all downloads below.'
  }

  const money = (cents, currency) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100)
  const el = (tag, cls, text) => {
    const n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  fetch('/v1/plans')
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((catalog) => {
      const plans = document.getElementById('plans')
      for (const p of catalog.plans) {
        const c = el('div', 'card plan' + (p.highlight ? ' highlight' : ''))
        c.append(el('h3', '', p.name), el('p', 'muted small', `${p.trafficGb} GB every month`))
        const price = el('p', 'price', money(p.priceCents, p.currency))
        price.append(el('span', 'muted small', ' / month'))
        c.append(price, el('p', 'muted small', `${money(Math.round(p.priceCents / p.trafficGb), p.currency)} per GB`))
        const ul = el('ul')
        for (const f of p.features) ul.append(el('li', '', f))
        c.append(ul)
        plans.append(c)
      }
      const payg = document.getElementById('payg')
      for (const p of catalog.payg || []) {
        const c = el('div', 'card plan')
        c.append(el('h3', '', `${p.trafficGb} GB`), el('p', 'price', money(p.priceCents, p.currency)))
        c.append(el('p', 'muted small', `${money(Math.round(p.priceCents / p.trafficGb), p.currency)} per GB, never expires`))
        payg.append(c)
      }
    })
    .catch(() => {
      document.getElementById('pricing').hidden = true
    })
})()
