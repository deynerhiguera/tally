// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EncryptedFileStorage, type SessionCipher } from './session-storage'

// Reverses the bytes: enough to show the file never holds the plain text.
const cipher: SessionCipher = {
  encrypt: (plain) => Buffer.from(plain, 'utf8').reverse(),
  decrypt: (data) => Buffer.from(data).reverse().toString('utf8'),
}

let dir: string
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'tally-session-'))))
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('EncryptedFileStorage', () => {
  it('keeps items in one encrypted, private file', () => {
    const path = join(dir, 'auth', 'sync-session.bin')
    const storage = new EncryptedFileStorage(path, cipher)
    expect(storage.getItem('session')).toBeNull()
    storage.setItem('session', '{"token":"abc"}')
    storage.setItem('other', 'x')
    expect(new EncryptedFileStorage(path, cipher).getItem('session')).toBe('{"token":"abc"}')
    expect(statSync(path).mode & 0o777).toBe(0o600)

    storage.removeItem('other')
    expect(storage.getItem('other')).toBeNull()
    storage.removeItem('session')
    expect(existsSync(path)).toBe(false)
  })

  it('reads a file it cannot decrypt as signed out, and clears it', () => {
    const path = join(dir, 'sync-session.bin')
    writeFileSync(path, 'garbage')
    const storage = new EncryptedFileStorage(path, cipher)
    expect(storage.getItem('session')).toBeNull()
    writeFileSync(path, cipher.encrypt('"just a string"'))
    expect(storage.getItem('session')).toBeNull()
    storage.clear()
    expect(existsSync(path)).toBe(false)
  })
})
