import { isTimeOfDay, type TimeOfDay } from '../domain/time'

/** App preferences, kept outside the database so they survive imports: `settings.json` on the Mac, app preferences on Android. */
export interface Settings {
  demoMode: boolean
  showInMenuBar: boolean
  reminderEnabled: boolean
  reminderTime: TimeOfDay
  /** Morning "never miss twice" notification for good habits missed yesterday. */
  missAlertEnabled: boolean
  /** Supabase project URL for cloud sync ('' = not set up). */
  syncUrl: string
  /** Supabase anon (public) key; row level security protects the data. */
  syncAnonKey: string
}

export const DEFAULT_SETTINGS: Settings = {
  demoMode: false,
  showInMenuBar: true,
  reminderEnabled: false,
  reminderTime: '21:00',
  missAlertEnabled: true,
  syncUrl: '',
  syncAnonKey: '',
}

/** Reads saved settings. Unknown keys are dropped and wrong types fall back to defaults. */
export function parseSettings(raw: unknown): Settings {
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const bool = (key: 'demoMode' | 'showInMenuBar' | 'reminderEnabled' | 'missAlertEnabled') =>
    typeof value[key] === 'boolean' ? (value[key] as boolean) : DEFAULT_SETTINGS[key]
  const time = value['reminderTime']
  const text = (key: 'syncUrl' | 'syncAnonKey') =>
    typeof value[key] === 'string' ? (value[key] as string) : DEFAULT_SETTINGS[key]
  return {
    demoMode: bool('demoMode'),
    showInMenuBar: bool('showInMenuBar'),
    reminderEnabled: bool('reminderEnabled'),
    reminderTime: typeof time === 'string' && isTimeOfDay(time) ? time : DEFAULT_SETTINGS.reminderTime,
    missAlertEnabled: bool('missAlertEnabled'),
    syncUrl: text('syncUrl'),
    syncAnonKey: text('syncAnonKey'),
  }
}
