import { Menu, nativeImage, Tray, type MenuItemConstructorOptions } from 'electron'
import type { TraySummary } from './tray-summary'

interface TrayDeps {
  /** Path to `trayTemplate.png`; the `@2x` file next to it is picked up automatically. */
  iconPath: string
  summary(): Promise<TraySummary>
  /** "Friday, November 27" */
  dateLabel(): string
  openWindow(): void
  quit(): void
}

/**
 * The menu bar icon. Shows today's progress next to the icon ("3/7") and, on click,
 * a menu listing today's habits with their status. The menu is rebuilt on every click,
 * so it is always current; `refresh()` only updates the title.
 */
export class TrayController {
  private tray: Tray | null = null

  constructor(private readonly deps: TrayDeps) {}

  setVisible(visible: boolean): void {
    if (visible && !this.tray) this.create()
    if (!visible && this.tray) {
      this.tray.destroy()
      this.tray = null
    }
  }

  /** Updates the title. Errors are ignored: the menu bar keeps its last title. */
  refresh(): void {
    void this.deps
      .summary()
      .then(({ title }) => this.tray?.setTitle(title, { fontType: 'monospacedDigit' }))
      .catch(() => undefined)
  }

  private create(): void {
    const icon = nativeImage.createFromPath(this.deps.iconPath)
    icon.setTemplateImage(true)
    const tray = new Tray(icon)
    tray.setToolTip('Tally')
    const open = () => void this.buildMenu().then((menu) => tray.popUpContextMenu(menu))
    tray.on('click', open)
    tray.on('right-click', open)
    this.tray = tray
    this.refresh()
  }

  private async buildMenu(): Promise<Menu> {
    const { items } = await this.deps.summary()
    const habitItems: MenuItemConstructorOptions[] =
      items.length === 0
        ? [{ label: 'No habits for today', enabled: false }]
        : items.map((item) => ({ label: item.label, click: () => this.deps.openWindow() }))

    this.refresh()
    return Menu.buildFromTemplate([
      { label: `Today · ${this.deps.dateLabel()}`, enabled: false },
      { type: 'separator' },
      ...habitItems,
      { type: 'separator' },
      { label: 'Open Tally', accelerator: 'CommandOrControl+O', click: () => this.deps.openWindow() },
      { label: 'Quit Tally', accelerator: 'CommandOrControl+Q', click: () => this.deps.quit() },
    ])
  }
}
