import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, 'package.json'), 'utf8')) as {
  version: string
}

/** The Android web bundle: the same renderer, started by src/android/main.ts. Capacitor copies out/android. */
export default defineConfig({
  root: resolve(import.meta.dirname, 'src/android'),
  base: './',
  resolve: {
    alias: {
      '@shared': resolve(import.meta.dirname, 'src/shared'),
      '@renderer': resolve(import.meta.dirname, 'src/renderer/src'),
    },
  },
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [react()],
  build: {
    outDir: resolve(import.meta.dirname, 'out/android'),
    emptyOutDir: true,
    target: 'es2022',
  },
})
