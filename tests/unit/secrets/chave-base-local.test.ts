import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { caminhoChaveBaseLocal, criarArmazemChaveBaseLocal } from '../../../app/secrets/chave-base-local.js'
import { lerChavesPublicasConfiaveis, NOME_ARQUIVO_CHAVES_PUBLICAS, serializarChavesPublicas } from '../../../app/secrets/chaves-publicas-base.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase } from '../../../app/secrets/pacote-base-conhecimento.js'
import type { ProtetorLocal } from '../../../app/secrets/chaves-base-conhecimento-dev.js'

/** Protetor SINTÉTICO: só prova que o arquivo nunca guarda a chave em claro, sem depender de DPAPI. */
const protetorFalso: ProtetorLocal = { proteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a), desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0x5a) }
const protetorQuebrado: ProtetorLocal = { proteger: (d) => d, desproteger: () => { throw new Error('falha') } }

let pasta: string
beforeEach(() => {
  pasta = mkdtempSync(path.join(tmpdir(), 'aureon-chave-base-'))
})
afterEach(() => rmSync(pasta, { recursive: true, force: true }))

describe('armazém local da chave de ativação da base', () => {
  it('sem LOCALAPPDATA: ausente e não grava; com ele: grava protegido, relê e apaga', () => {
    expect(caminhoChaveBaseLocal({})).toBeNull()
    expect(criarArmazemChaveBaseLocal({}, protetorFalso).ler()).toEqual({ estado: 'ausente' })
    expect(() => criarArmazemChaveBaseLocal({}, protetorFalso).gravar(gerarChaveCifraBase())).toThrow()

    const env = { LOCALAPPDATA: pasta }
    const armazem = criarArmazemChaveBaseLocal(env, protetorFalso)
    expect(armazem.ler()).toEqual({ estado: 'ausente' })
    const chave = gerarChaveCifraBase()
    armazem.gravar(chave)
    const arquivo = caminhoChaveBaseLocal(env)!
    expect(arquivo).toBe(path.join(pasta, 'AureonFinancePortfolioDev', 'secrets', 'base-conhecimento-chave.dpapi'))
    expect(readFileSync(arquivo).toString('latin1')).not.toContain(Buffer.from(chave.chave).toString('base64'))
    const lida = armazem.ler()
    expect(lida.estado).toBe('presente')
    if (lida.estado === 'presente') {
      expect(lida.chave.id).toBe(chave.id)
      expect(Buffer.from(lida.chave.chave).equals(Buffer.from(chave.chave))).toBe(true)
    }
    armazem.apagar()
    expect(armazem.ler()).toEqual({ estado: 'ausente' })
  })

  it('arquivo ilegível ou com formato inesperado → decrypt_failed (só estados, nunca conteúdo)', () => {
    const env = { LOCALAPPDATA: pasta }
    criarArmazemChaveBaseLocal(env, protetorFalso).gravar(gerarChaveCifraBase())
    expect(criarArmazemChaveBaseLocal(env, protetorQuebrado).ler()).toEqual({ estado: 'decrypt_failed' })
    const arquivo = caminhoChaveBaseLocal(env)!
    writeFileSync(arquivo, protetorFalso.proteger(Buffer.from(JSON.stringify({ id: 'x', chave: 'AAAA' }))))
    expect(criarArmazemChaveBaseLocal(env, protetorFalso).ler()).toEqual({ estado: 'decrypt_failed' })
    writeFileSync(arquivo, protetorFalso.proteger(Buffer.from('não é json')))
    expect(criarArmazemChaveBaseLocal(env, protetorFalso).ler()).toEqual({ estado: 'decrypt_failed' })
  })
})

describe('chaves públicas confiáveis da base', () => {
  it('ida e volta; junta diretórios; arquivo ausente ou inválido não concede confiança', () => {
    const a = gerarParAssinaturaBase().publica
    const b = gerarParAssinaturaBase().publica
    const dirA = path.join(pasta, 'a')
    const dirB = path.join(pasta, 'b')
    const dirC = path.join(pasta, 'c')
    const dirVazio = path.join(pasta, 'vazio')
    for (const d of [dirA, dirB, dirC, dirVazio]) mkdirSync(d, { recursive: true })
    writeFileSync(path.join(dirA, NOME_ARQUIVO_CHAVES_PUBLICAS), serializarChavesPublicas([a]))
    writeFileSync(path.join(dirB, NOME_ARQUIVO_CHAVES_PUBLICAS), serializarChavesPublicas([b]))
    writeFileSync(path.join(dirC, NOME_ARQUIVO_CHAVES_PUBLICAS), '{ isto não é json')

    const lidas = lerChavesPublicasConfiaveis([dirA, dirB, dirC, dirVazio, path.join(pasta, 'inexistente')])
    expect(lidas.map((c) => c.id).sort()).toEqual([a.id, b.id].sort())
    expect(Buffer.from(lidas.find((c) => c.id === a.id)!.publica).equals(Buffer.from(a.publica))).toBe(true)
    expect(lerChavesPublicasConfiaveis([dirC, dirVazio])).toEqual([])
  })

  it('entradas com id inválido ou chave vazia são ignoradas', () => {
    writeFileSync(path.join(pasta, NOME_ARQUIVO_CHAVES_PUBLICAS), JSON.stringify({ chaves: [{ id: 'curto', publica: 'AAAA' }, { id: 'a'.repeat(32), publica: '' }, { id: 'b'.repeat(32), publica: 'AAAA' }] }))
    expect(lerChavesPublicasConfiaveis([pasta]).map((c) => c.id)).toEqual(['b'.repeat(32)])
  })
})
