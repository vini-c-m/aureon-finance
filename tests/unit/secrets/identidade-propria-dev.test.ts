import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import path from 'node:path'
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { obterIdentidadesPropriasDemo, caminhoIdentidadePropriaDev, lerIdentidadesPropriasBrutas } from '../../../app/secrets/identidade-propria-dev.js'

/**
 * Atalho de identidade própria para AUREON_TEST_MODE/demo — nunca ativa em
 * produção, nunca hardcode de PII (usa `env` injetado, nunca `process.env`
 * global mutado, para não vazar entre testes).
 */
describe('identidade-propria-dev — obterIdentidadesPropriasDemo (demo/teste, nunca produção)', () => {
  it('AUREON_TEST_MODE ausente/false: sempre [], mesmo com a variável de identidade definida', () => {
    expect(obterIdentidadesPropriasDemo({ AUREON_IDENTIDADE_PROPRIA_DEMO: 'Fulano de Tal' })).toEqual([])
    expect(obterIdentidadesPropriasDemo({ AUREON_TEST_MODE: 'false', AUREON_IDENTIDADE_PROPRIA_DEMO: 'Fulano de Tal' })).toEqual([])
  })

  it('AUREON_TEST_MODE=true sem variável de identidade: []', () => {
    expect(obterIdentidadesPropriasDemo({ AUREON_TEST_MODE: 'true' })).toEqual([])
  })

  it('AUREON_TEST_MODE=true com uma identidade', () => {
    expect(obterIdentidadesPropriasDemo({ AUREON_TEST_MODE: 'true', AUREON_IDENTIDADE_PROPRIA_DEMO: 'Fulano de Tal' })).toEqual([
      'fulano de tal'
    ])
  })

  it('múltiplas identidades separadas por vírgula/ponto-e-vírgula/quebra de linha, normalizadas', () => {
    const env = { AUREON_TEST_MODE: 'true', AUREON_IDENTIDADE_PROPRIA_DEMO: ' Fulano De Tal ,Outra Pessoa;Terceiro\nQuarto ' }
    expect(obterIdentidadesPropriasDemo(env)).toEqual(['fulano de tal', 'outra pessoa', 'terceiro', 'quarto'])
  })
})

describe('caminhoIdentidadePropriaDev — isolamento por banco descartável', () => {
  it('com AUREON_DISPOSABLE_DB_PATH definido: deriva do MESMO diretório do banco descartável, ignora LOCALAPPDATA por completo', () => {
    const caminho = caminhoIdentidadePropriaDev({
      AUREON_TEST_MODE: 'true',
      AUREON_DISPOSABLE_DB_PATH: 'C:\\Users\\alguem\\AppData\\Local\\Temp\\aureon-teste-xyz\\aureon.db',
      LOCALAPPDATA: 'C:\\Users\\alguem\\AppData\\Local' // presente, mas nunca deveria ser usado aqui
    })
    expect(caminho).toBe(path.win32.join('C:\\Users\\alguem\\AppData\\Local\\Temp\\aureon-teste-xyz', 'identidade-propria-teste.dpapi'))
    expect(caminho).not.toContain('AureonFinancePortfolioDev')
  })

  it('sem AUREON_DISPOSABLE_DB_PATH (produção real, ou teste de integração que isola só LOCALAPPDATA): caminho de sempre, baseado em LOCALAPPDATA', () => {
    expect(caminhoIdentidadePropriaDev({ LOCALAPPDATA: 'C:\\Users\\alguem\\AppData\\Local' })).toBe(
      path.win32.join('C:\\Users\\alguem\\AppData\\Local', 'AureonFinancePortfolioDev', 'secrets', 'identidade-propria.dpapi')
    )
  })

  it('AUREON_TEST_MODE=true sozinho, SEM AUREON_DISPOSABLE_DB_PATH: nunca ativa isolamento — mesma trava que os testes de integração de identidade real já provam em produção', () => {
    const caminho = caminhoIdentidadePropriaDev({ AUREON_TEST_MODE: 'true', LOCALAPPDATA: 'C:\\Users\\alguem\\AppData\\Local' })
    expect(caminho).toBe(path.win32.join('C:\\Users\\alguem\\AppData\\Local', 'AureonFinancePortfolioDev', 'secrets', 'identidade-propria.dpapi'))
  })

  it('nem AUREON_DISPOSABLE_DB_PATH nem LOCALAPPDATA definidos: null (ambiente anômalo), nunca um caminho inventado', () => {
    expect(caminhoIdentidadePropriaDev({})).toBeNull()
  })
})

describe('lerIdentidadesPropriasBrutas — falha real de leitura nunca vira lista vazia', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'aureon-identidade-brutas-'))
  })
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('arquivo ausente: ok:true, lista vazia (caso normal, nunca erro)', () => {
    const arquivo = path.join(dir, 'nao-existe.dpapi')
    expect(lerIdentidadesPropriasBrutas(arquivo)).toEqual({ ok: true, identidades: [] })
  })

  it('arquivo presente mas corrompido (não é um blob DPAPI válido): ok:false — nunca "lista vazia" disfarçando uma falha real', () => {
    const arquivo = path.join(dir, 'corrompido.dpapi')
    writeFileSync(arquivo, 'isto-nao-e-hex-dpapi-valido', 'utf-8')
    const resultado = lerIdentidadesPropriasBrutas(arquivo)
    expect(resultado.ok).toBe(false)
  })
})
