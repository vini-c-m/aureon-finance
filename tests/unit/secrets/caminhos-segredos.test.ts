import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { definirPerfilSegredos, migrarSegredosParaProducao, pastaSegredos } from '../../../app/secrets/caminhos-segredos.js'
import { caminhoPinPrivacidade } from '../../../app/secrets/pin-privacidade.js'
import { caminhoChaveBaseLocal, criarArmazemChaveBaseLocal } from '../../../app/secrets/chave-base-local.js'
import { caminhoCredencialC6ExtratoDev } from '../../../app/secrets/credencial-dpapi-dev.js'
import type { ProtetorLocal } from '../../../app/secrets/chaves-base-conhecimento-dev.js'

/**
 *  (T1/D7): pasta única de segredos — produção `AureonFinancePortfolio`, desenvolvimento/teste `AureonFinancePortfolioDev` — e migração POR CÓPIA, sem apagar a
 * origem. Tudo com `LOCALAPPDATA` descartável e um "protetor" fictício (XOR), nunca DPAPI real nem segredo real.
 */
const PROTETOR_FALSO: ProtetorLocal = {
  proteger: (b) => Uint8Array.from([0x41, ...b.map((x) => x ^ 0x5a)]),
  desproteger: (b) => { if (b[0] !== 0x41) throw new Error('decrypt_failed'); return Uint8Array.from(b.subarray(1)).map((x) => x ^ 0x5a) }
}
const podeAbrir = (b: Uint8Array) => { try { PROTETOR_FALSO.desproteger(b); return true } catch { return false } }

let base: string
let env: NodeJS.ProcessEnv
beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), 'aureon-segredos-')); env = { LOCALAPPDATA: base } })
afterEach(() => { definirPerfilSegredos('desenvolvimento'); rmSync(base, { recursive: true, force: true }) })

describe('pasta de segredos por ambiente', () => {
  it('padrão (testes/desenvolvimento) = AureonFinancePortfolioDev; produção = AureonFinancePortfolio; todos os módulos seguem a mesma pasta', () => {
    expect(pastaSegredos(env)).toBe(path.join(base, 'AureonFinancePortfolioDev', 'secrets'))
    expect(path.dirname(caminhoPinPrivacidade(env)!)).toBe(path.join(base, 'AureonFinancePortfolioDev', 'secrets'))
    definirPerfilSegredos('producao')
    expect(pastaSegredos(env)).toBe(path.join(base, 'AureonFinancePortfolio', 'secrets'))
    for (const c of [caminhoPinPrivacidade(env), caminhoChaveBaseLocal(env), caminhoCredencialC6ExtratoDev(env)]) expect(path.dirname(c!)).toBe(path.join(base, 'AureonFinancePortfolio', 'secrets'))
  })
  it('sem LOCALAPPDATA: null (nunca um caminho inventado)', () => {
    expect(pastaSegredos({})).toBeNull()
  })
})

describe('migração por cópia Dev → produção', () => {
  const dev = () => path.join(base, 'AureonFinancePortfolioDev', 'secrets')
  const prod = () => path.join(base, 'AureonFinancePortfolio', 'secrets')
  function semear() {
    mkdirSync(dev(), { recursive: true })
    writeFileSync(path.join(dev(), 'pin-privacidade.dpapi'), PROTETOR_FALSO.proteger(Buffer.from('pin-ficticio')))
    writeFileSync(path.join(dev(), 'base-conhecimento-chave.dpapi'), PROTETOR_FALSO.proteger(Buffer.from('k-ficticia')))
    writeFileSync(path.join(dev(), 'ilegivel.dpapi'), Buffer.from('nao-protegido'))
    writeFileSync(path.join(dev(), 'pin-privacidade.ativo'), '{"v":1}') // não é .dpapi: fora da migração
  }

  it('copia os legíveis, recusa o ilegível, NUNCA apaga a origem; idempotente', () => {
    semear()
    const origemAntes = readFileSync(path.join(dev(), 'pin-privacidade.dpapi'))
    const r = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r.arquivos).toEqual([
      { nome: 'base-conhecimento-chave.dpapi', estado: 'copiado' },
      { nome: 'ilegivel.dpapi', estado: 'decrypt_failed' },
      { nome: 'pin-privacidade.dpapi', estado: 'copiado' }
    ])
    expect(readFileSync(path.join(prod(), 'pin-privacidade.dpapi')).equals(origemAntes)).toBe(true)
    expect(existsSync(path.join(prod(), 'ilegivel.dpapi'))).toBe(false)
    for (const n of ['pin-privacidade.dpapi', 'base-conhecimento-chave.dpapi', 'ilegivel.dpapi', 'pin-privacidade.ativo']) expect(existsSync(path.join(dev(), n))).toBe(true)
    const r2 = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r2.arquivos.filter((a) => a.estado === 'copiado')).toHaveLength(0)
  })

  it('destino já presente: o de produção vence (nunca sobrescrito)', () => {
    semear()
    mkdirSync(prod(), { recursive: true })
    const atual = PROTETOR_FALSO.proteger(Buffer.from('k-producao'))
    writeFileSync(path.join(prod(), 'base-conhecimento-chave.dpapi'), atual)
    const r = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r.arquivos.find((a) => a.nome === 'base-conhecimento-chave.dpapi')?.estado).toBe('ja-presente')
    expect(readFileSync(path.join(prod(), 'base-conhecimento-chave.dpapi')).equals(Buffer.from(atual))).toBe(true)
  })

  it('sem pasta antiga: nada a fazer', () => {
    expect(migrarSegredosParaProducao({ env, podeAbrir }).arquivos).toEqual([])
  })

  it('a chave da base copiada é lida no caminho de produção (instalação já ativada não pede o código ao atualizar)', () => {
    mkdirSync(dev(), { recursive: true })
    const armDev = criarArmazemChaveBaseLocal(env, PROTETOR_FALSO)
    armDev.gravar({ id: 'a'.repeat(32), chave: new Uint8Array(32).fill(7) })
    definirPerfilSegredos('producao')
    expect(criarArmazemChaveBaseLocal(env, PROTETOR_FALSO).ler().estado).toBe('ausente')
    migrarSegredosParaProducao({ env, podeAbrir })
    const lida = criarArmazemChaveBaseLocal(env, PROTETOR_FALSO).ler()
    expect(lida.estado).toBe('presente')
  })
})

describe('chave da base: escrita atômica', () => {
  it('grava por temporário + rename; nenhum temporário sobra; regravar substitui a cópia ilegível', () => {
    const arm = criarArmazemChaveBaseLocal(env, PROTETOR_FALSO)
    const caminho = caminhoChaveBaseLocal(env)!
    mkdirSync(path.dirname(caminho), { recursive: true })
    writeFileSync(caminho, 'corrompido')
    expect(arm.ler().estado).toBe('decrypt_failed')
    arm.gravar({ id: 'b'.repeat(32), chave: new Uint8Array(32).fill(3) })
    expect(arm.ler().estado).toBe('presente')
    expect(existsSync(`${caminho}.gravando`)).toBe(false)
  })
  it('falha ao proteger: o arquivo anterior fica intacto e nenhum temporário sobra', () => {
    const arm = criarArmazemChaveBaseLocal(env, { proteger: () => { throw new Error('x') }, desproteger: PROTETOR_FALSO.desproteger })
    const caminho = caminhoChaveBaseLocal(env)!
    mkdirSync(path.dirname(caminho), { recursive: true })
    writeFileSync(caminho, 'anterior')
    expect(() => arm.gravar({ id: 'c'.repeat(32), chave: new Uint8Array(32) })).toThrow()
    expect(readFileSync(caminho, 'utf8')).toBe('anterior')
    expect(existsSync(`${caminho}.gravando`)).toBe(false)
  })
})

describe('migração: formato hexadecimal do blob (credenciais, identidades, contrapartes)', () => {
  it('blob em texto hexadecimal é conferido decodificado e copiado byte a byte (formato preservado)', () => {
    const dev = path.join(base, 'AureonFinancePortfolioDev', 'secrets')
    mkdirSync(dev, { recursive: true })
    const hex = Buffer.from(PROTETOR_FALSO.proteger(Buffer.from('credencial-ficticia'))).toString('hex')
    writeFileSync(path.join(dev, 'c6-fatura-master.dpapi'), hex, 'utf-8')
    writeFileSync(path.join(dev, 'hex-invalido.dpapi'), 'zz-nao-hex', 'utf-8')
    const r = migrarSegredosParaProducao({ env, podeAbrir })
    expect(r.arquivos).toEqual([
      { nome: 'c6-fatura-master.dpapi', estado: 'copiado' },
      { nome: 'hex-invalido.dpapi', estado: 'decrypt_failed' }
    ])
    expect(readFileSync(path.join(base, 'AureonFinancePortfolio', 'secrets', 'c6-fatura-master.dpapi'), 'utf-8')).toBe(hex)
  })
})
