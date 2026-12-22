import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { AcessoCorpusNegado, dentroDoCorpus } from '../helpers/guarda-corpus.js'
import { FRASE_AUTORIZACAO_CORPUS } from '../../app/application/politica-ambiente-execucao.js'

/**
 * Guarda de corpus privado nas suítes sintéticas. SEGURO: os caminhos usados são FICTÍCIOS (nomes que não existem) dentro da pasta do corpus; a guarda recusa
 * ANTES de qualquer acesso, então nenhum arquivo real é aberto, listado ou lido. A guarda já está instalada neste processo por `tests/setup-guarda-corpus.ts`.
 */
const RAIZ = process.cwd()
const CORPUS = path.join(RAIZ, 'documentos-reais')
const FICTICIO = path.join(CORPUS, 'subpasta-ficticia', 'arquivo-ficticio-inexistente.zip')

describe('dentroDoCorpus (lógica de caminho)', () => {
  it('reconhece o corpus por caminho absoluto, relativo, com `..`, outra caixa e URL', () => {
    expect(dentroDoCorpus(FICTICIO, CORPUS)).toBe(true)
    expect(dentroDoCorpus(path.join('documentos-reais', 'x.zip'), CORPUS)).toBe(true) // relativo ao cwd
    expect(dentroDoCorpus(path.join(RAIZ, 'tests', '..', 'documentos-reais', 'x.zip'), CORPUS)).toBe(true)
    expect(dentroDoCorpus(FICTICIO.toUpperCase(), CORPUS)).toBe(true)
    expect(dentroDoCorpus(new URL(`file:///${FICTICIO.replace(/\\/g, '/')}`), CORPUS)).toBe(true)
    expect(dentroDoCorpus(CORPUS, CORPUS)).toBe(true)
  })
  it('não confunde pastas parecidas nem aceita tipos que não são caminho', () => {
    expect(dentroDoCorpus(path.join(RAIZ, 'documentos-reais-outro', 'x'), CORPUS)).toBe(false)
    expect(dentroDoCorpus(path.join(RAIZ, 'tests', 'x.ts'), CORPUS)).toBe(false)
    expect(dentroDoCorpus(42, CORPUS)).toBe(false)
  })
})

describe('guarda instalada no fs deste processo (suíte sintética)', () => {
  it('leitura síncrona, assíncrona (callback e promessa), stream, listagem e cópia do corpus são recusadas', async () => {
    expect(() => fs.readFileSync(FICTICIO)).toThrow(AcessoCorpusNegado)
    expect(() => fs.openSync(FICTICIO, 'r')).toThrow(AcessoCorpusNegado)
    expect(() => fs.readdirSync(CORPUS)).toThrow(AcessoCorpusNegado)
    expect(() => fs.statSync(FICTICIO)).toThrow(AcessoCorpusNegado)
    expect(() => fs.createReadStream(FICTICIO)).toThrow(AcessoCorpusNegado)
    expect(() => fs.copyFileSync(FICTICIO, path.join(RAIZ, 'saida-ficticia.bin'))).toThrow(AcessoCorpusNegado)
    await expect(fs.promises.readFile(FICTICIO)).rejects.toThrow(AcessoCorpusNegado)
    await expect(fs.promises.readdir(CORPUS)).rejects.toThrow(AcessoCorpusNegado)
    const erro = await new Promise<unknown>((resolve) => { fs.readFile(FICTICIO, (e) => resolve(e)) })
    expect(erro).toBeInstanceOf(AcessoCorpusNegado)
  })
  it('variações de caminho não contornam: `..`, relativo e caixa diferente', () => {
    expect(() => fs.readFileSync(path.join(RAIZ, 'tests', '..', 'documentos-reais', 'x.zip'))).toThrow(AcessoCorpusNegado)
    expect(() => fs.readFileSync(path.join('documentos-reais', 'x.zip'))).toThrow(AcessoCorpusNegado)
    expect(() => fs.readFileSync(FICTICIO.toUpperCase())).toThrow(AcessoCorpusNegado)
  })
  it('existsSync/accessSync dizem "não existe" (o padrão do projeto vira skip explícito) e o resto do fs segue normal', () => {
    expect(fs.existsSync(CORPUS)).toBe(false)
    expect(fs.existsSync(FICTICIO)).toBe(false)
    expect(() => fs.accessSync(FICTICIO)).toThrow(/ENOENT/)
    expect(fs.existsSync(path.join(RAIZ, 'package.json'))).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(RAIZ, 'package.json'), 'utf8')).name).toBe('aureon-finance-portfolio')
  })
  it('a mensagem de recusa não expõe o caminho completo, só o nome do arquivo', () => {
    try { fs.readFileSync(FICTICIO) } catch (e) { expect(String((e as Error).message)).toContain('arquivo-ficticio-inexistente.zip'); expect(String((e as Error).message)).not.toContain(RAIZ) }
  })
})

describe('runners do Playwright versionados: nenhum nasce sem a barreira; o de corpus exige a frase do operador', () => {
  // Sem depender do Git: lista os runners do Playwright direto do disco (raiz e tests/e2e).
  const versionados = ['', 'tests/e2e'].flatMap((d) => fs.readdirSync(path.join(RAIZ, d)).filter((n) => /^playwright.*config.*\.ts$/.test(n)).map((n) => (d ? d + '/' + n : n)))
  it('há ao menos o runner sintético da raiz e o de tests/e2e', () => {
    expect(versionados).toEqual(expect.arrayContaining(['playwright.config.ts', 'tests/e2e/playwright.config.ts']))
  })
  it('cada configuração versionada instala a barreira; as sintéticas bloqueiam o corpus', () => {
    for (const arq of versionados) {
      const texto = fs.readFileSync(path.join(RAIZ, arq), 'utf8')
      expect(texto, `${arq} sem instalarGuarda`).toMatch(/instalarGuarda\(\{ corpus: '(bloqueado|autorizado)' \}\)/)
      if (!arq.includes('corpus')) expect(texto, `${arq} deve bloquear corpus`).toMatch(/corpus: 'bloqueado'/)
    }
  })
  it('este repositório não traz runner que acesse documentos reais: o de corpus não existe aqui', () => {
    expect(fs.existsSync(path.join(RAIZ, 'playwright.corpus.config.ts'))).toBe(false)
    expect(FRASE_AUTORIZACAO_CORPUS.length).toBeGreaterThan(20)
  })
})
