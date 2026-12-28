// Draws the PNG icons from the SVG files in assets. Run with: npm run icons
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const scales = [1, 1.25, 1.5, 2, 3]
const icons = [
  ['icon', 'build/icon.png', 512],
  ...['tray', 'tray-waiting', 'trayTemplate'].flatMap((name) =>
    scales.map((scale) => [name, `resources/${name}${scale === 1 ? '' : `@${scale}x`}.png`, 16 * scale]),
  ),
]

app.setPath('userData', join(root, 'node_modules/.cache/icons'))
app.commandLine.appendSwitch('force-device-scale-factor', '1')
app.disableHardwareAcceleration()

async function draw() {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('data:text/html,')
  for (const [name, target, size] of icons) {
    const svg = readFileSync(join(root, 'assets', `${name}.svg`), 'utf8')
    const url = `data:image/svg+xml,${encodeURIComponent(svg.replace('<svg ', `<svg width="${size}" height="${size}" `))}`
    const png = await window.webContents.executeJavaScript(`(async () => {
      const image = new Image()
      image.src = ${JSON.stringify(url)}
      await image.decode()
      const canvas = Object.assign(document.createElement('canvas'), { width: ${size}, height: ${size} })
      canvas.getContext('2d').drawImage(image, 0, 0)
      return canvas.toDataURL('image/png').split(',')[1]
    })()`)
    writeFileSync(join(root, target), Buffer.from(png, 'base64'))
    console.log(target)
  }
}

app.whenReady().then(draw).then(
  () => app.exit(0),
  (error) => {
    console.error(error)
    app.exit(1)
  },
)
