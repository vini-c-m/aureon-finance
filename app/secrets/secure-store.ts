import { safeStorage } from 'electron'

/**
 * Adaptador mínimo sobre o cofre do SO (safeStorage/DPAPI no Windows).
 *
 * Regras: plaintext nunca é persistido por este
 * módulo; nada aqui grava em disco, loga ou expõe o valor em claro — o
 * chamador decide onde guardar o Buffer cifrado (fora do escopo da F0).
 */

export function isSecureStorageAvailable(): boolean {
  return safeStorage.isEncryptionAvailable()
}

export function sealSecret(plainText: string): Buffer {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Armazenamento seguro do sistema operacional indisponível.')
  }
  return safeStorage.encryptString(plainText)
}

export function openSecret(cipherText: Buffer): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('Armazenamento seguro do sistema operacional indisponível.')
  }
  return safeStorage.decryptString(cipherText)
}

/**
 * Prova de round-trip sem nunca expor o segredo para fora deste módulo:
 * usado pelo canal IPC `secrets:selfTest`, que devolve só um booleano ao
 * renderer — nunca o texto original nem o cifrado.
 */
export function runSelfTest(): boolean {
  const probe = `aureon-self-test-${Date.now()}`
  const sealed = sealSecret(probe)
  const opened = openSecret(sealed)
  return opened === probe
}
