// Renders resources/icon.png and resources/tray.png from the in-app logo so they always match.
// Run: npm run icons
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
const svg = fs.readFileSync(path.join(root, 'src/renderer/src/assets/logo.svg'), 'utf8')

/** Draws the logo on a canvas (not limited by screen size) with `pad` px of transparent margin. */
async function render(win, size, pad, shadow) {
  const src = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  const dataUrl = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = c.height = ${size}
      const ctx = c.getContext('2d')
      if (${shadow}) {
        ctx.shadowColor = 'rgba(46,16,101,0.55)'
        ctx.shadowBlur = ${size / 28}
        ctx.shadowOffsetY = ${size / 64}
      }
      ctx.drawImage(img, ${pad}, ${pad}, ${size - pad * 2}, ${size - pad * 2})
      resolve(c.toDataURL('image/png'))
    }
    img.onerror = reject
    img.src = ${JSON.stringify(src)}
  })`)
  return Buffer.from(dataUrl.split(',')[1], 'base64')
}

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } })
  await win.loadURL('about:blank')
  fs.writeFileSync(path.join(root, 'resources/icon.png'), await render(win, 1024, 72, true))
  fs.writeFileSync(path.join(root, 'resources/tray.png'), await render(win, 64, 2, false))
  console.log('wrote resources/icon.png and resources/tray.png')
  app.exit(0)
})
