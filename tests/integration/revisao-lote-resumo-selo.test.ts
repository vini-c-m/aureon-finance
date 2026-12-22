import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { importarTaxonomia } from '../../app/persistence/repositorio-taxonomia.js'
import { obterRevisaoLote, obterResumoRevisaoLote } from '../../app/application/revisao-lote-classificacao.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'

/**
 *  (pós-homologação 2027): o canal leve do selo devolve EXATAMENTE a contagem/valor de PIX/TED materiais da revisão completa — mesma leitura, mesma função.
 * Banco descartável e documento Banco A sintético. Falha de leitura nunca vira zero.
 */
let tempDir: string
let opened: OpenedDatabase
const linha = (descricao: string, detalhe: string, valor: string, dia: string) => [`${dia}/03/2026`, descricao, detalhe, '1', valor, 'Saída'] as const

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-resumo-selo-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (e) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(e as Error).message}`)
    }
  }
})

async function importar(linhas: ReturnType<typeof linha>[]) {
  await importarTaxonomia(opened.db, [{ categoria: 'Casa', subcategoria: 'Reforma' }])
  const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ...linhas])
  await criarProcessadorComPersistencia(opened.db)(bytes)
  await promoverItensElegiveis(opened.db)
}

describe('revisaoLote.resumo × revisaoLote.obter', () => {
  it('mesma contagem e mesmo valor de PIX/TED de R$ 5 mil ou mais sem finalidade', async () => {
    await importar([
      linha('PIX ENVIADO', 'PESSOA A TESTE', '-6.000,00', '02'),
      linha('PIX ENVIADO', 'PESSOA B TESTE', '-7.500,50', '03'),
      linha('PIX ENVIADO', 'PESSOA A TESTE', '-50,00', '04'),
      linha('MERCADO TESTE', '', '-30,00', '05')
    ])
    const completa = await obterRevisaoLote(opened.db)
    const leve = await obterResumoRevisaoLote(opened.db)
    if (completa.estado !== 'ok' || leve.estado !== 'ok') throw new Error('leitura indisponível')
    expect(completa.resumo.pixTedMateriais?.quantidade).toBeGreaterThan(0)
    expect(leve.pixTedMateriais).toEqual(completa.resumo.pixTedMateriais)
  })

  it('banco sem movimentos: zero declarado (leitura ok), igual à revisão completa', async () => {
    const completa = await obterRevisaoLote(opened.db)
    const leve = await obterResumoRevisaoLote(opened.db)
    if (completa.estado !== 'ok' || leve.estado !== 'ok') throw new Error('leitura indisponível')
    expect(leve.pixTedMateriais).toEqual(completa.resumo.pixTedMateriais)
  })

  it('falha de leitura devolve { estado: "erro" }, nunca zero', async () => {
    const quebrado = new Proxy({}, { get: () => { throw new Error('leitura indisponível') } }) as unknown as typeof opened.db
    expect(await obterResumoRevisaoLote(quebrado)).toEqual({ estado: 'erro' })
  })
})
