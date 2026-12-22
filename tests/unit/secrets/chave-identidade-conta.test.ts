import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { resolverChaveIdentidadeConta, type CofreSegredos } from '../../../app/secrets/chave-identidade-conta.js'
import { calcularKcvIdentidadeConta } from '../../../app/persistence/repositorio-identidade-conta.js'

/**
 * Ciclo de vida da chave de identidade de conta
 * o cofre real (safeStorage/DPAPI) é substituído por um cofre de teste
 * reversível, o que permite exercitar instalação nova, reabertura, perda,
 * substituição e corrupção sem Electron.
 */
let dir: string
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'aureon-chave-'))
})
afterEach(() => {
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const NOME = 'identidade-conta.chave'
const cofre = (sobras: Partial<CofreSegredos> = {}): CofreSegredos => ({
  disponivel: () => true,
  selar: (t) => Buffer.from(`cofre:${Buffer.from(t).reverse().toString('base64')}`),
  abrir: (c) => {
    const s = c.toString()
    if (!s.startsWith('cofre:')) throw new Error('não decifra')
    return Buffer.from(s.slice(6), 'base64').reverse().toString()
  },
  ...sobras
})

describe('resolverChaveIdentidadeConta', () => {
  it('instalação nova (sem arquivo, banco sem identidade): gera a chave, cifrada, e a reabertura devolve a MESMA chave', () => {
    const a = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })
    expect(a).toBeDefined()
    expect(a!.length).toBe(32)
    const arquivo = readFileSync(path.join(dir, NOME))
    expect(arquivo.toString()).not.toContain(Buffer.from(a!).toString('base64')) // nunca em claro
    const b = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: false, cofre: cofre() })
    expect(Buffer.from(b!).equals(Buffer.from(a!))).toBe(true)
  })

  it('perda da chave com identidade já registrada: NÃO gera outra (undefined) e não cria arquivo', () => {
    const r = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: false, cofre: cofre() })
    expect(r).toBeUndefined()
    expect(existsSync(path.join(dir, NOME))).toBe(false)
  })

  it('arquivo que não decifra nunca é sobrescrito nem regenerado, mesmo com permitirGerar', () => {
    writeFileSync(path.join(dir, NOME), Buffer.from('lixo-nao-decifravel'))
    const antes = readFileSync(path.join(dir, NOME))
    const r = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })
    expect(r).toBeUndefined()
    expect(readFileSync(path.join(dir, NOME)).equals(antes)).toBe(true)
  })

  it('cofre indisponível ou chave curta demais: undefined', () => {
    expect(resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre({ disponivel: () => false }) })).toBeUndefined()
    writeFileSync(path.join(dir, NOME), cofre().selar(Buffer.from('curta').toString('base64')))
    expect(resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: false, cofre: cofre() })).toBeUndefined()
  })

  it('arquivo substituído por OUTRA chave válida é lido como outra chave — o KCV do banco (não este módulo) é quem a rejeita', () => {
    const original = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })!
    rmSync(path.join(dir, NOME))
    const outra = resolverChaveIdentidadeConta({ diretorioDoBanco: dir, permitirGerar: true, cofre: cofre() })!
    expect(calcularKcvIdentidadeConta(outra)).not.toBe(calcularKcvIdentidadeConta(original))
  })
})
