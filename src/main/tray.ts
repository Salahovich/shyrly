import { join } from 'node:path'
import { Menu, nativeImage, Tray } from 'electron'

interface TrayOptions {
  /** Folder with the tray images. */
  resources: string
  onOpen: () => void
  onQuit: () => void
}

/** The icon beside the clock. It keeps Shyrly reachable while its window is closed. */
export class TrayIcon {
  private readonly tray: Tray
  private readonly images
  private waiting = -1

  constructor(private readonly options: TrayOptions) {
    const image = (name: string) => nativeImage.createFromPath(join(options.resources, `${name}.png`))
    this.images =
      process.platform === 'darwin'
        ? { idle: image('trayTemplate'), waiting: image('trayTemplate') }
        : { idle: image('tray'), waiting: image('tray-waiting') }
    this.tray = new Tray(this.images.idle)
    this.tray.on('click', options.onOpen)
    this.update(0)
  }

  /** Shows how many questions wait for an answer. */
  update(waiting: number): void {
    if (waiting === this.waiting) return
    this.waiting = waiting
    const question = waiting === 1 ? '1 request is waiting' : `${waiting} requests are waiting`
    this.tray.setImage(waiting > 0 ? this.images.waiting : this.images.idle)
    this.tray.setToolTip(waiting > 0 ? `Shyrly: ${question}` : 'Shyrly')
    // macOS has no waiting image, because its menu bar icons have one colour.
    if (process.platform === 'darwin') this.tray.setTitle(waiting > 0 ? String(waiting) : '')
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        ...(waiting > 0 ? [{ label: question, enabled: false }] : []),
        { label: 'Open Shyrly', click: this.options.onOpen },
        { type: 'separator' },
        { label: 'Quit Shyrly', click: this.options.onQuit },
      ]),
    )
  }

  destroy(): void {
    this.tray.destroy()
  }
}
