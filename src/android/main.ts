import { createAndroidApi } from './android-api'

declare const __APP_VERSION__: string

// The renderer reads `window.tally` like it does on the Mac, so the screens stay the same.
window.tally = await createAndroidApi(__APP_VERSION__)
await import('../renderer/src/main')
