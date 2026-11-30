// Draws the app icon. Run with: npx electron scripts/icon.cjs
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { app, BrowserWindow, nativeImage } = require('electron')

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1d2740"/><stop offset="1" stop-color="#3f5a93"/></linearGradient>
<radialGradient id="glow"><stop offset="0" stop-color="#ffc56a" stop-opacity=".85"/><stop offset="1" stop-color="#ffc56a" stop-opacity="0"/></radialGradient>
<clipPath id="tile"><rect x="100" y="100" width="824" height="824" rx="186"/></clipPath></defs>
<g clip-path="url(#tile)"><rect width="1024" height="1024" fill="url(#sky)"/>
<circle cx="512" cy="470" r="330" fill="url(#glow)"/>
<path d="M0 690 Q 250 600 512 676 T 1024 640 V1024 H0Z" fill="#141b2d"/>
<circle cx="512" cy="470" r="112" fill="#ffc56a"/></g></svg>`

const out = path.join(__dirname, '..', 'build')
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true, useContentSize: true, enableLargerThanScreen: true })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<style>*{margin:0}body{background:transparent;overflow:hidden}</style><canvas id="c" width="1024" height="1024"></canvas>`))
  const url = await win.webContents.executeJavaScript(`new Promise((resolve) => { const image = new Image(); image.onload = () => {
    const c = document.getElementById('c'); c.getContext('2d').drawImage(image, 0, 0); resolve(c.toDataURL('image/png')) };
    image.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}' })`)
  const full = nativeImage.createFromDataURL(url)
  const png = (size) => full.resize({ width: size, height: size, quality: 'best' }).toPNG()
  fs.mkdirSync(out, { recursive: true })
  fs.writeFileSync(path.join(out, 'icon.png'), full.toPNG())

  const set = path.join(out, 'icon.iconset')
  fs.mkdirSync(set, { recursive: true })
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(set, `icon_${size}x${size}.png`), png(size))
    fs.writeFileSync(path.join(set, `icon_${size}x${size}@2x.png`), png(size * 2))
  }
  if (process.platform === 'darwin') execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(out, 'icon.icns')])
  fs.rmSync(set, { recursive: true })

  // An .ico file is a small directory followed by PNG images.
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  const images = sizes.map(png)
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((size, i) => {
    const at = 6 + 16 * i
    header.writeUInt8(size % 256, at)
    header.writeUInt8(size % 256, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(images[i].length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += images[i].length
  })
  fs.writeFileSync(path.join(out, 'icon.ico'), Buffer.concat([header, ...images]))
  app.quit()
})
