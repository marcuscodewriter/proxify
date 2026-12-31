// Dev helper: drive the running app over the Chrome DevTools Protocol.
// Usage: node scripts/cdp.mjs eval "<js expression>"   |   node scripts/cdp.mjs shot out.png
import fs from 'node:fs'

const PORT = process.env.CDP_PORT ?? '9333'
setTimeout(() => {
  console.error('CDP timeout')
  process.exit(1)
}, 15000).unref()
const [cmd, arg] = process.argv.slice(2)

const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()
const page = targets.find((t) => t.type === 'page' && !t.url.startsWith('devtools'))
if (!page) throw new Error('No page target')

const ws = new WebSocket(page.webSocketDebuggerUrl)
let id = 0
const pending = new Map()
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data)
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg)
    pending.delete(msg.id)
  }
}
await new Promise((r) => (ws.onopen = r))
const send = (method, params = {}) =>
  new Promise((resolve) => {
    const i = ++id
    pending.set(i, resolve)
    ws.send(JSON.stringify({ id: i, method, params }))
  })

if (cmd === 'eval') {
  const r = await send('Runtime.evaluate', { expression: arg, awaitPromise: true, returnByValue: true })
  console.log(JSON.stringify(r.result?.result?.value ?? r.result, null, 2))
} else if (cmd === 'reload') {
  await send('Page.reload')
  await new Promise((r) => setTimeout(r, 2500))
} else if (cmd === 'shot') {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false })
  await new Promise((r) => setTimeout(r, 400))
  const r = await send('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(arg, Buffer.from(r.result.data, 'base64'))
  console.log('saved', arg)
}
ws.close()
