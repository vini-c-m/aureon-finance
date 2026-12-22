import { describe, expect, it, afterEach } from 'vitest'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Dpapi } from '@primno/dpapi'
import { caminhoCredencialC6ExtratoDev, definirCredencialDpapi, lerCredencialDpapi, removerCredencialDpapi } from '../../../app/secrets/credencial-dpapi-dev.js'

/**
 * Nenhuma senha real é usada aqui — só strings de teste seladas com DPAPI
 * de verdade (CurrentUser). Nunca imprime o valor: assertions comparam por
 * igualdade ou checam só presença/ausência/sucesso/falha (
 * "Segredos" — guardrail de debug de segredo).
 */

let tempDir: string | undefined

afterEach(() => {
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = undefined
  }
})

function selarCredencialSintetica(senhaTeste: string): string {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
  const bytes = Buffer.from(senhaTeste, 'utf16le')
  const protegido = Dpapi.protectData(bytes, null, 'CurrentUser')
  const hex = Buffer.from(protegido).toString('hex')
  const arquivo = path.join(tempDir, 'credencial-teste.dpapi')
  writeFileSync(arquivo, hex, 'utf-8')
  return arquivo
}

describe('lerCredencialDpapi', () => {
  it('lê corretamente uma credencial sintética selada com DPAPI real (round-trip)', () => {
    const arquivo = selarCredencialSintetica('123456')
    const resultado = lerCredencialDpapi(arquivo)
    expect(resultado.presente).toBe(true)
    if (resultado.presente) expect(resultado.senha).toBe('123456')
  })

  it('reporta ausência quando o arquivo não existe (credential_present: false)', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivoInexistente = path.join(tempDir, 'nao-existe.dpapi')
    const resultado = lerCredencialDpapi(arquivoInexistente)
    expect(resultado).toEqual({ presente: false, motivo: 'arquivo_ausente' })
  })

  it('reporta decrypt_failed quando o conteúdo está corrompido (não é hex DPAPI válido)', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'corrompido.dpapi')
    writeFileSync(arquivo, 'nao-e-hex-dpapi-valido', 'utf-8')
    const resultado = lerCredencialDpapi(arquivo)
    expect(resultado).toEqual({ presente: false, motivo: 'decrypt_failed' })
  })

  it('reporta decrypt_failed quando o hex é bem formado mas não é um blob DPAPI real', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'hex-invalido.dpapi')
    writeFileSync(arquivo, 'deadbeef'.repeat(20), 'utf-8')
    const resultado = lerCredencialDpapi(arquivo)
    expect(resultado.presente).toBe(false)
  })

  it('nunca inclui o valor da senha em um resultado de falha', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'corrompido.dpapi')
    writeFileSync(arquivo, 'nao-e-hex-dpapi-valido', 'utf-8')
    const resultado = lerCredencialDpapi(arquivo)
    expect(Object.keys(resultado).sort()).toEqual(['motivo', 'presente'])
  })
})

describe('caminhoCredencialC6ExtratoDev', () => {
  it('deriva o caminho a partir de LOCALAPPDATA quando definido', () => {
    const anterior = process.env['LOCALAPPDATA']
    process.env['LOCALAPPDATA'] = 'C:\\Fake\\LocalAppData'
    try {
      const caminho = caminhoCredencialC6ExtratoDev()
      expect(caminho).toBe(path.join('C:\\Fake\\LocalAppData', 'AureonFinancePortfolioDev', 'secrets', 'c6-extrato-conta.dpapi'))
    } finally {
      if (anterior === undefined) delete process.env['LOCALAPPDATA']
      else process.env['LOCALAPPDATA'] = anterior
    }
  })

  it('devolve null quando LOCALAPPDATA não está definido', () => {
    const anterior = process.env['LOCALAPPDATA']
    delete process.env['LOCALAPPDATA']
    try {
      expect(caminhoCredencialC6ExtratoDev()).toBeNull()
    } finally {
      if (anterior !== undefined) process.env['LOCALAPPDATA'] = anterior
    }
  })
})

describe('definirCredencialDpapi / removerCredencialDpapi', () => {
  it('cadastra e depois lê corretamente a mesma senha (round-trip via UI)', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'sub', 'credencial.dpapi')
    definirCredencialDpapi(arquivo, 'senha-cadastrada-pela-ui')
    const resultado = lerCredencialDpapi(arquivo)
    expect(resultado.presente).toBe(true)
    if (resultado.presente) expect(resultado.senha).toBe('senha-cadastrada-pela-ui')
  })

  it('trocar substitui o conteúdo inteiro — a senha antiga nunca mais é lida', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'credencial.dpapi')
    definirCredencialDpapi(arquivo, 'senha-antiga')
    definirCredencialDpapi(arquivo, 'senha-nova')
    const resultado = lerCredencialDpapi(arquivo)
    expect(resultado.presente).toBe(true)
    if (resultado.presente) expect(resultado.senha).toBe('senha-nova')
  })

  it('rejeita senha vazia (nunca "cadastra" uma senha vazia)', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'credencial.dpapi')
    expect(() => definirCredencialDpapi(arquivo, '')).toThrow()
    expect(existsSync(arquivo)).toBe(false)
  })

  it('remover apaga o arquivo; leitura depois reporta arquivo_ausente', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'credencial.dpapi')
    definirCredencialDpapi(arquivo, 'senha-a-remover')
    removerCredencialDpapi(arquivo)
    expect(existsSync(arquivo)).toBe(false)
    expect(lerCredencialDpapi(arquivo)).toEqual({ presente: false, motivo: 'arquivo_ausente' })
  })

  it('remover é idempotente — arquivo já ausente não lança', () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-cred-teste-'))
    const arquivo = path.join(tempDir, 'nunca-existiu.dpapi')
    expect(() => removerCredencialDpapi(arquivo)).not.toThrow()
  })
})
