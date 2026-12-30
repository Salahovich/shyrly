// Draws every picture the promo film uses: real Shyrly screens with made-up devices, and the type.
// Usage: electron promo/capture.cjs <output folder> [--tall]   (after npm run build)
// --tall draws the narrower pictures of the 9:16 version.
const { app, BrowserWindow, nativeTheme } = require('electron')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')

const root = join(__dirname, '..')
const out = resolve(process.argv[2])
const tall = process.argv.includes('--tall')
mkdirSync(out, { recursive: true })
app.setPath('userData', join(root, 'node_modules/.cache/promo'))
app.disableHardwareAcceleration()

const font = pathToFileURL(join(root, 'node_modules/@fontsource-variable/dm-sans/files/dm-sans-latin-wght-normal.woff2'))
const sprites = []
/** Middle of the button the pointer presses, in points from the corner of its card. */
const buttons = { ACCEPT_AT: [592, 163], ALLOW_AT: [570, 164] }
let watchdog
const alive = (step) => {
  clearTimeout(watchdog)
  watchdog = setTimeout(() => { console.error(`Stuck after ${step}`); app.exit(1) }, 8000)
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function open(scale, preload) {
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
    show: false,
    transparent: true,
    frame: false,
    webPreferences: { offscreen: true, contextIsolation: false, sandbox: false, ...(preload && { preload }) },
  })
  // The debugger only answers once there is a page.
  await window.loadURL('about:blank')
  const { debugger: cdp } = window.webContents
  cdp.attach()
  await cdp.sendCommand('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
  await cdp.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1200, height: 900, deviceScaleFactor: scale, mobile: false })
  window.webContents.on('console-message', ({ level, message }) => level === 'error' && console.error('page:', message))
  const run = (code) => window.webContents.executeJavaScript(code)
  /** Saves the element, plus `pad` pixels around it for its shadow. Sizes are in CSS pixels. */
  const shoot = async (name, selector, pad = 0) => {
    await run('document.fonts.ready.then(() => new Promise((r) => setTimeout(r, 60)))')
    const box = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.ceil(r.width), height: Math.ceil(r.height) } })()`)
    const clip = { x: box.x - pad, y: box.y - pad, width: box.width + 2 * pad, height: box.height + 2 * pad, scale: 1 }
    const { data } = await cdp.sendCommand('Page.captureScreenshot', { format: 'png', clip })
    writeFileSync(join(out, `${name}.png`), Buffer.from(data, 'base64'))
    sprites.push({ name, w: clip.width, h: clip.height })
    alive(name)
    return clip
  }
  return { window, run, shoot }
}

// Real app, staged state

const GB = 1e9
const device = (id, name, kind = 'computer') => ({
  id, name, kind, platform: kind === 'phone' ? 'android' : 'win32', online: true, encrypted: true, address: '192.168.1.20', via: 'local',
})
const laptop = device('laptop', 'Living room laptop')
const phone = device('phone-1', 'My phone', 'phone')
const video = { name: 'Beach trip.mp4', kind: 'file', size: 1.2 * GB, fileCount: 1 }
const transfer = (extra) => ({
  id: 't1', direction: 'out', peerId: 'laptop', peerName: 'Living room laptop', items: [video], fileCount: 1,
  totalBytes: video.size, doneBytes: 0, speed: 0, status: 'waiting', createdAt: new Date(2026, 11, 28, 10, 24).getTime(), ...extra,
})
const state = (extra) => ({
  self: { id: 'me', platform: 'win32', addresses: ['192.168.1.10'], port: 53531 },
  settings: {
    name: 'Studio PC', saveDir: 'D:\\Shared', visible: true, theme: 'system', tailscale: true, closeToTray: true, explainedTray: true,
    trusted: [], verified: [{ id: 'laptop', name: laptop.name }, { id: 'me', name: 'Studio PC' }], agentAccess: true, agentDevices: [], addresses: [],
  },
  devices: [device('kitchen', 'Kitchen PC'), laptop, phone], phones: [], hasTailscale: true, agentsRunning: true, agentRequests: [], transfers: [], ...extra,
})

/** Hides everything except the card that asks. */
const alone = `document.head.insertAdjacentHTML('beforeend', '<style>.app{background:none!important;box-shadow:none!important;overflow:visible!important}.app *{visibility:hidden}.offer,.offer *{visibility:visible!important}.main,.dock{overflow:visible!important}</style>'); 1`

const frameCss = `
  :root, body { background: transparent !important }
  #root { position: absolute; left: 80px; top: 80px; width: ${tall ? 640 : 880}px; height: ${tall ? 640 : 540}px }
  /* Same as the app's own layout for narrow windows. */
  .app { ${tall ? 'grid-template-columns: 200px minmax(0, 1fr);' : ''} position: relative; background: var(--background); border-radius: 12px; overflow: hidden;
    box-shadow: 0 0 0 1px var(--border), 0 30px 60px rgb(10 14 40 / 28%), 0 8px 18px rgb(10 14 40 / 16%) }
  .offer { box-shadow: 0 0 0 1px var(--border), 0 26px 50px rgb(10 14 40 / 30%), 0 6px 14px rgb(10 14 40 / 16%) !important }
  *, *::before, *::after { transition: none !important; animation: none !important }
  .controls { position: absolute; right: 0; top: 0; display: flex; color: var(--muted) }
  .controls svg { width: 46px; height: 48px }`
const controls = `<svg viewBox="0 0 46 48"><path d="M18 24.5h10" stroke="currentColor"/></svg>
  <svg viewBox="0 0 46 48"><rect x="18.5" y="19.5" width="9" height="9" fill="none" stroke="currentColor"/></svg>
  <svg viewBox="0 0 46 48"><path d="M18.5 19.5l9 9m0-9l-9 9" stroke="currentColor"/></svg>`

async function captureApp() {
  const preload = join(root, 'node_modules/.cache/promo-preload.cjs')
  writeFileSync(preload, `
    window.initial = undefined
    const never = async () => undefined
    window.shyrly = new Proxy({
      platform: 'win32', isFirewallBlocking: async () => false,
      getState: () => new Promise((done) => { window.give = done }),
      onState: (listener) => { window.push = listener; return () => {} },
      pathsOf: () => [],
    }, { get: (target, key) => target[key] ?? never })`)
  const { run, shoot, window } = await open(2.5, preload)
  const load = async (first) => {
    await window.loadFile(join(root, 'out/renderer/index.html'))
    for (let i = 0; i < 40 && !(await run('!!window.give')); i++) await sleep(50)
    await run(`document.head.insertAdjacentHTML('beforeend', ${JSON.stringify(`<style>${frameCss}</style>`)}); window.give(${JSON.stringify(first)}); 1`)
    await sleep(150)
    await run(`document.querySelector('.app').insertAdjacentHTML('beforeend', ${JSON.stringify(`<div class="controls">${controls}</div>`)}); 1`)
  }
  const measure = async (name, clip) => {
    if (!tall) return
    const [x, y] = await run(`(() => { const r = document.querySelector('.offer .button-primary').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2] })()`)
    buttons[name] = [Math.round(x - clip.x), Math.round(y - clip.y)]
  }
  const push = async (next) => { await run(`window.push(${JSON.stringify(next)}); 1`); await sleep(60) }

  nativeTheme.themeSource = 'dark'
  await load(state())
  await shoot('app_idle', '.app', 70)
  const drag = (type) => run(`(() => { const data = new DataTransfer(); data.items.add(new File(['x'], 'a.mp4'))
    const row = document.querySelector('[data-drop-device="laptop"]')
    row.dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: data })) })()`)
  await drag('dragenter')
  await sleep(60)
  await shoot('app_over', '.app', 70)
  await drag('dragleave')
  await run(`document.querySelector('[data-drop-device="laptop"]').click(); document.activeElement.blur()`)
  await push(state({ transfers: [transfer()] }))
  await shoot('app_wait', '.app', 70)
  for (let i = 0; i < 16; i++) {
    const done = (video.size * (i + 0.4)) / 16
    await push(state({ transfers: [transfer({ status: 'active', doneBytes: done, speed: 312e6 + 9e6 * Math.sin(i * 2) })] }))
    await shoot(`app_go${String(i).padStart(2, '0')}`, '.app', 70)
  }
  const at = new Date(2026, 11, 28, 10, 24).getTime()
  await push(state({ transfers: [transfer({ status: 'done', doneBytes: video.size, finishedAt: at })] }))
  await shoot('app_done', '.app', 70)

  const report = { name: 'report.pdf', kind: 'file', size: 2.4e6, fileCount: 1, path: 'C:\\Projects\\launch\\report.pdf' }
  await push(state({ agentRequests: [{
    id: 'r', agent: 'Claude Code', peerId: phone.id, peerName: phone.name, items: [report], fileCount: 1, totalBytes: report.size, secrets: [], canAlwaysAllow: true, createdAt: at,
  }] }))
  await run(alone)
  await measure('ALLOW_AT', await shoot('ask', '.offer', 60))

  nativeTheme.themeSource = 'light'
  await load(state({
    devices: [{ ...laptop, id: 'me', name: 'Studio PC' }],
    transfers: [transfer({ id: 'old', direction: 'in', peerId: 'me', peerName: 'Studio PC', status: 'done' }), transfer({ direction: 'in', peerId: 'me', peerName: 'Studio PC' })],
  }))
  await run(alone)
  await measure('ACCEPT_AT', await shoot('offer', '.offer', 60))
  window.destroy()
}

async function capturePhone() {
  nativeTheme.themeSource = 'light'
  const { window, run, shoot } = await open(2.5)
  const page = readFileSync(join(root, 'src/phone/index.html'), 'utf8').match(/<body>([\s\S]*?)<script/)[1]
  const style = readFileSync(join(root, 'src/phone/style.css'), 'utf8').replace(/^body \{/m, '#phone {').replace('/dm-sans.woff2', font.href)
  const file = join(out, 'phone.html')
  // The page asks its computer for news; here the answers are staged.
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>${style}
    html, body { background: transparent !important; margin: 0 } #phone { position: absolute; left: 100px; top: 60px; margin: 0; width: 340px; min-height: 0 !important; height: 690px;
      background: var(--background); border-radius: 44px; overflow: hidden; padding-top: 26px; outline: 11px solid #15171c;
      box-shadow: 0 0 0 12.5px #3a3e48, 0 40px 70px 10px rgb(60 10 30 / 34%) }
    #dock { position: absolute !important; left: 0; right: 0; bottom: 0 }
    /* The film does not say which kind of connection this is, so it does not claim encryption. */
    #status { visibility: hidden }
    #phone::before { content: ''; position: absolute; left: 50%; top: 11px; width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: #15171c }</style>
    <body><div id="phone">${page}</div><script>
      let version = 0, view
      const base = { computer: 'Studio PC', name: 'My phone', encrypted: true, wanted: [], devices: [{ id: 'pc', name: 'Studio PC', kind: 'computer', platform: 'win32' }] }
      window.stage = (transfers) => { view = { ...base, transfers }; version++ }
      stage([])
      Object.defineProperty(window, 'localStorage', { value: { getItem: () => 'key', setItem() {}, removeItem() {} } })
      window.fetch = async () => ({ ok: true, json: async () => ({ version, view }) })
    </script><script type="module">${readFileSync(join(root, 'src/phone/app.js'), 'utf8')}</script>`)
  await window.loadFile(file)
  await sleep(400)
  await shoot('phone_empty', '#phone', 70)
  const size = 48e6
  const show = async (name, status, sent, saved) => {
    await run(`stage([${JSON.stringify({ id: 'p', toPhone: true, peer: 'Studio PC', fileCount: 24, status, doneBytes: sent, totalBytes: size, items: [{ name: 'Photos', kind: 'folder', size, sentBytes: sent, saved, url: '#' }] })}])`)
    await sleep(260)
    await shoot(name, '#phone', 70)
  }
  await show('phone_offer', 'waiting', 0, false)
  for (let i = 0; i < 6; i++) await show(`phone_go${i}`, 'active', (size * (i + 0.5)) / 6, false)
  await show('phone_done', 'done', size, true)
  window.destroy()
}

async function captureType() {
  const { window, run, shoot } = await open(3)
  const { encode } = await import('uqr')
  const code = encode('https://example.com/shyrly', { border: 2 })
  const cells = code.data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join('')
  const line = (id, text, size, color, extra = '') => `<p id="${id}" style="font-size:${size}px;color:${color};${extra}">${text}</p>`
  const ink = '#16181d'
  const file = join(out, 'type.html')
  writeFileSync(file, `<!doctype html><meta charset="utf-8"><style>
    @font-face { font-family: DM; src: url('${font}'); font-weight: 100 1000 }
    body { margin: 40px; font-family: DM; width: 1100px } p { width: max-content; margin: 0 0 14px; padding: 4px 6px 10px; line-height: 1.02; font-weight: 640; letter-spacing: -0.035em; text-align: ${tall ? 'center' : 'left'} }
    .soft { font-weight: 480; letter-spacing: -0.015em } .mono { font: 500 19px/1.4 Consolas, monospace; letter-spacing: 0 }
    #file { width: 216px; background: #fff; border-radius: 16px; padding: 10px; margin: 150px; box-shadow: 0 22px 44px rgb(20 10 50 / 26%), 0 4px 10px rgb(20 10 50 / 14%); }
    #file svg { display: block; width: 100%; border-radius: 9px } #file b { display: block; margin: 10px 4px 0; font-weight: 620; font-size: 17px; letter-spacing: -.01em; color: ${ink} } #file small { margin: 0 4px 2px; display: block; font-size: 14px; color: #66666f }
    #qr { width: 230px; padding: 14px; background: #fff; border-radius: 22px; margin: 150px; box-shadow: 0 26px 50px rgb(80 10 40 / 24%) } #qr svg { display: block }
    #term { width: ${tall ? 400 : 560}px; height: 102px; margin: 150px; border-radius: 14px; background: #16181d; box-shadow: 0 0 0 1px #2c2f37, 0 26px 50px rgb(0 0 0 / 40%); padding: 18px 22px; box-sizing: border-box; color: #8b909c }
    #cursor { width: 30px; margin: 10px }</style>
    ${line('here', 'It’s here.', 64, ink)}${line('there', 'You need<br>it there.', 64, '#fff')}
    ${line('drop', 'Drop it on a device.', 58, ink)}${line('accept', 'They say yes.', 58, ink)}${line('arrives', 'It’s there.', 58, ink)}
    ${line('scan', 'Phones<br>just scan.', 76, ink)}<p id="scan2" class="soft" style="font-size:27px;color:#6b3148">No app to install.</p>
    ${line('agent', 'Or ask your agent.', 58, '#f5f5f5')}${line('first', 'It asks you first.', 58, '#f5f5f5')}
    ${line('account', 'No account.', 64, ink)}${line('cloud', 'No cloud.', 64, '#fff')}
    <p id="tag" class="soft" style="font-size:29px;color:#5a5f6b">From one device to the next.</p>
    <div id="name" style="width:max-content">${readFileSync(join(root, 'assets/logo.svg'), 'utf8').replace('<svg ', '<svg height="120" ').replace(/<path d="M50[^>]*>/g, '')}</div>
    <p id="prompt" class="mono" style="color:#f5f5f5">send the report to my phone</p><p id="sent" class="mono" style="color:#5fd6a6">Sent report.pdf to My phone</p>
    <div id="term"><span class="mono" style="color:#ffb3cc">&gt;</span></div>
    <div id="file"><svg viewBox="0 0 196 116"><rect width="196" height="116" fill="#ffd9a8"/><circle cx="138" cy="50" r="20" fill="#fff4dc"/><path d="M0 62h196v54H0z" fill="#3f7bea"/><path d="M0 84c30-9 52 6 86 0s60-10 110 0v32H0z" fill="#79a7ff"/><path d="M0 104c44-14 90-4 196-2v14H0z" fill="#ffeccb"/><circle cx="98" cy="58" r="19" fill="#16181d" fill-opacity=".72"/><path d="M92 48l17 10-17 10z" fill="#fff"/></svg><b>Beach trip.mp4</b><small>1.2 GB</small></div>
    <div id="qr"><svg viewBox="0 0 ${code.size} ${code.size}"><path d="${cells}" fill="${ink}" shape-rendering="crispEdges"/></svg></div>
    <svg id="cursor" viewBox="0 0 30 42"><path d="M3 2v29l7-6.6 4.700 11.200 5.300-2.200-4.700-11H25z" fill="#fff" stroke="#16181d" stroke-width="2.200" stroke-linejoin="round"/></svg>
    <div id="tap" style="width:44px;height:44px;border-radius:50%;background:rgb(22 24 29/22%);box-shadow:inset 0 0 0 2px rgb(22 24 29/45%)"></div>`)
  await window.loadFile(file)
  await sleep(200)
  await run(`document.body.style.height='3600px';1`)
  await window.webContents.debugger.sendCommand('Emulation.setDeviceMetricsOverride', { width: 1200, height: 3600, deviceScaleFactor: 3, mobile: false })
  for (const id of ['here', 'there', 'drop', 'accept', 'arrives', 'scan', 'scan2', 'agent', 'first', 'account', 'cloud', 'tag', 'name', 'prompt', 'sent', 'cursor', 'tap']) await shoot(id, `#${id}`)
  for (const id of ['file', 'qr', 'term']) await shoot(id, `#${id}`, 56)
  window.destroy()
}

app.on('window-all-closed', () => {})
app.whenReady().then(async () => {
  alive('start')
  await captureApp()
  await capturePhone()
  await captureType()
  // One slot per picture, and its size in points.
  const rows = sprites.map(({ name, w, h }, i) => `pub const ${name.toUpperCase()}: Sprite = Sprite { slot: ${i + 1}u32, w: ${w}.0, h: ${h}.0 }`)
  const paths = sprites.map(({ name }, i) => `        bloodshot.ImageSpec { slot: ${i + 1}u32, path: "target/shyrly${tall ? '-tall' : ''}-art/${name}.png".clone() }`)
  writeFileSync(join(out, 'data.blood'), `/// Written by promo/capture.cjs in the Shyrly repository. Do not edit.
namespace bloodshot.shyrly${tall ? '_tall' : ''}

pub const TALL: bool = ${tall}
${Object.entries(buttons).map(([name, [x, y]]) => `pub const ${name}_X: f32 = ${x}.0\npub const ${name}_Y: f32 = ${y}.0`).join('\n')}

@derive(Copy)
pub struct Sprite { pub slot: u32, pub w: f32, pub h: f32 }

${rows.join('\n')}

pub fn pictures() -> Vec<bloodshot.ImageSpec> {
    [
${paths.join('\n')}
    ]
}
`)
  console.log(sprites.length, 'pictures')
  app.exit(0)
}).catch((error) => { console.error(error); app.exit(1) })
