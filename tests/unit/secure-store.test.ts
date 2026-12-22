import { describe, expect, it, vi, beforeEach } from 'vitest'

/**
 * `electron` só é funcional dentro de um processo Electron real — por
 * isso o módulo é mockado aqui. O comportamento real de safeStorage/DPAPI
 * é validado de verdade no E2E (tests/e2e), dentro do Electron real.
 */
vi.mock('electron', () => {
  let available = true
  return {
    safeStorage: {
      isEncryptionAvailable: () => available,
      encryptString: (plain: string) => Buffer.from(`ENC(${plain})`, 'utf-8'),
      decryptString: (cipher: Buffer) => {
        const text = cipher.toString('utf-8')
        const match = /^ENC\((.*)\)$/.exec(text)
        if (!match) throw new Error('cifra inválida')
        return match[1]!
      },
      __setAvailable: (value: boolean) => {
        available = value
      }
    }
  }
})

const { safeStorage } = await import('electron')
const { sealSecret, openSecret, isSecureStorageAvailable, runSelfTest } = await import(
  '../../app/secrets/secure-store.js'
)

describe('secure-store — adaptador sobre o cofre do SO', () => {
  beforeEach(() => {
    // @ts-expect-error método de teste injetado no mock acima
    safeStorage.__setAvailable(true)
  })

  it('sela e abre um segredo via round-trip, devolvendo Buffer (nunca string em claro)', () => {
    // O mock acima não reproduz a cifra real da DPAPI — isso é validado de
    // verdade no E2E, dentro do Electron real. Este teste prova só o
    // contrato do adaptador: sealSecret devolve Buffer, nunca string, e o
    // valor original só volta explicitamente por openSecret.
    const sealed = sealSecret('minha-senha-do-banco')
    expect(Buffer.isBuffer(sealed)).toBe(true)
    expect(openSecret(sealed)).toBe('minha-senha-do-banco')
  })

  it('runSelfTest prova o round-trip e devolve só um booleano', () => {
    const result = runSelfTest()
    expect(result).toBe(true)
    expect(typeof result).toBe('boolean')
  })

  it('reporta indisponibilidade do cofre do SO sem inventar um segredo', () => {
    // @ts-expect-error método de teste injetado no mock acima
    safeStorage.__setAvailable(false)
    expect(isSecureStorageAvailable()).toBe(false)
    expect(() => sealSecret('x')).toThrow()
  })
})
