import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'com.deynerhiguera.tally',
  appName: 'Tally',
  webDir: 'out/android',
  android: { path: 'android' },
  // Native calls are never logged: they carry the Supabase session and habit data.
  loggingBehavior: 'none',
}

export default config
