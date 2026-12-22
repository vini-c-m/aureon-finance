import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  caminhosChavesBase,
  chavesBasePresentes,
  ErroChavesBase,
  lerChaveCifraBase,
  lerChavePrivadaAssinaturaBase,
  lerChavePublicaAssinaturaBase,
  salvarChavesBase,
  type ProtetorLocal
} from '../../../app/secrets/chaves-base-conhecimento-dev.js'
import { gerarChaveCifraBase, gerarParAssinaturaBase } from '../../../app/secrets/pacote-base-conhecimento.js'

/** Protetor SINTÉTICO (inverte os bits): só para provar que o arquivo nunca guarda a chave em claro, sem depender de DPAPI. */
const protetorFalso: ProtetorLocal = {
  proteger: (d) => Uint8Array.from(d, (b) => b ^ 0xff),
  desproteger: (d) => Uint8Array.from(d, (b) => b ^ 0xff)
}
const protetorQuebrado: ProtetorLocal = {
  proteger: (d) => d,
  desproteger: () => {
    throw new Error('falha')
  }
}

describe('chaves do publicador da base (fora do repositório)', () => {
  let pasta: string
  beforeEach(() => {
    pasta = mkdtempSync(path.join(tmpdir(), 'aureon-chaves-base-'))
  })
  afterEach(() => rmSync(pasta, { recursive: true, force: true }))

  it('exige LOCALAPPDATA e grava sob AureonFinancePortfolioDev/base-conhecimento', () => {
    expect(() => caminhosChavesBase({})).toThrow(ErroChavesBase)
    expect(caminhosChavesBase({ LOCALAPPDATA: pasta }).pasta).toBe(path.join(pasta, 'AureonFinancePortfolioDev', 'base-conhecimento'))
  })

  it('salva e relê; a chave de cifra e a privada nunca ficam em claro no arquivo; a pública fica legível', () => {
    const caminhos = caminhosChavesBase({ LOCALAPPDATA: pasta })
    const cifra = gerarChaveCifraBase()
    const par = gerarParAssinaturaBase()
    salvarChavesBase(caminhos, { cifra, privada: par.privada, publica: par.publica }, protetorFalso)
    expect(chavesBasePresentes(caminhos)).toEqual({ cifra: true, assinaturaPrivada: true, assinaturaPublica: true })

    const arquivoCifra = readFileSync(caminhos.cifra)
    expect(arquivoCifra.toString('latin1')).not.toContain(Buffer.from(cifra.chave).toString('base64'))
    expect(readFileSync(caminhos.assinaturaPrivada).toString('latin1')).not.toContain(Buffer.from(par.privada.privada).toString('base64'))

    const lida = lerChaveCifraBase(caminhos, protetorFalso)
    expect(lida.id).toBe(cifra.id)
    expect(Buffer.from(lida.chave).equals(Buffer.from(cifra.chave))).toBe(true)
    expect(lerChavePrivadaAssinaturaBase(caminhos, protetorFalso).id).toBe(par.privada.id)
    expect(Buffer.from(lerChavePublicaAssinaturaBase(caminhos).publica).equals(Buffer.from(par.publica.publica))).toBe(true)
  })

  it('nunca sobrescreve chaves existentes', () => {
    const caminhos = caminhosChavesBase({ LOCALAPPDATA: pasta })
    const par = gerarParAssinaturaBase()
    salvarChavesBase(caminhos, { cifra: gerarChaveCifraBase(), privada: par.privada, publica: par.publica }, protetorFalso)
    const outra = gerarParAssinaturaBase()
    expect(() => salvarChavesBase(caminhos, { cifra: gerarChaveCifraBase(), privada: outra.privada, publica: outra.publica }, protetorFalso)).toThrow(/ja-existem/)
  })

  it('ausente → "ausentes"; falha ao desproteger → "decrypt_failed" (só estados, nunca conteúdo)', () => {
    const caminhos = caminhosChavesBase({ LOCALAPPDATA: pasta })
    expect(() => lerChaveCifraBase(caminhos, protetorFalso)).toThrow(/ausentes/)
    const par = gerarParAssinaturaBase()
    salvarChavesBase(caminhos, { cifra: gerarChaveCifraBase(), privada: par.privada, publica: par.publica }, protetorFalso)
    expect(() => lerChaveCifraBase(caminhos, protetorQuebrado)).toThrow(/decrypt_failed/)
  })
})
