import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

/** Encrypts the Supabase session at rest: Electron's `safeStorage` (Keychain) in the app. */
export interface SessionCipher {
  encrypt(plain: string): Buffer
  decrypt(data: Buffer): string
}

/**
 * Key-value storage for the Supabase auth client (session and refresh token), kept in one
 * encrypted file in the user data folder, never in settings.json or the database. A file that
 * can't be decrypted (e.g. copied from another Mac) reads as signed out.
 */
export class EncryptedFileStorage {
  constructor(
    private readonly path: string,
    private readonly cipher: SessionCipher,
  ) {}

  getItem(key: string): string | null {
    return this.read()[key] ?? null
  }

  setItem(key: string, value: string): void {
    this.write({ ...this.read(), [key]: value })
  }

  removeItem(key: string): void {
    this.write(Object.fromEntries(Object.entries(this.read()).filter(([name]) => name !== key)))
  }

  /** Forgets everything (sign out). */
  clear(): void {
    rmSync(this.path, { force: true })
  }

  private read(): Record<string, string> {
    if (!existsSync(this.path)) return {}
    try {
      const parsed: unknown = JSON.parse(this.cipher.decrypt(readFileSync(this.path)))
      return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {}
    } catch {
      return {}
    }
  }

  private write(items: Record<string, string>): void {
    if (Object.keys(items).length === 0) return this.clear()
    mkdirSync(dirname(this.path), { recursive: true })
    writeFileSync(this.path, this.cipher.encrypt(JSON.stringify(items)), { mode: 0o600 })
  }
}
