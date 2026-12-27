import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '@shared/api/settings'

export { DEFAULT_SETTINGS, type Settings }

/**
 * Reads and writes `settings.json`. Unknown keys are dropped and wrong types fall back to
 * defaults, so a hand-edited or older file never breaks startup.
 */
export class SettingsStore {
  private readonly path: string
  private current: Settings

  constructor(dir: string) {
    this.path = join(dir, 'settings.json')
    this.current = this.read()
  }

  get(): Settings {
    return { ...this.current }
  }

  update(change: Partial<Settings>): Settings {
    this.current = { ...this.current, ...change }
    writeFileSync(this.path, `${JSON.stringify(this.current, null, 2)}\n`, 'utf8')
    return this.get()
  }

  private read(): Settings {
    if (!existsSync(this.path)) return { ...DEFAULT_SETTINGS }
    try {
      return parseSettings(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }
}
