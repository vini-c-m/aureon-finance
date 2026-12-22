import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { declararCompetencia } from '../../app/persistence/repositorio-competencia.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirAtivosOoxmlSintetico } from '../unit/ingestion/ativos/fixtures.js'

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-ativos-ooxml-'))
  opened = openDatabase(path.join(tempDir, 'aureon-teste.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function snapshotPersistencia(): Record<string, number> {
  const tabelas = ['documento_fisico', 'documento_processamento', 'registro_extraido', 'item_proposto', 'entidade_definitiva'] as const
  return Object.fromEntries(
    tabelas.map((tabela) => {
      const linha = opened.sqlite.prepare(`SELECT COUNT(*) AS quantidade FROM ${tabela}`).get() as { quantidade: number }
      return [tabela, linha.quantidade]
    })
  )
}

describe('Ativos OOXML — persistência, identidade, competência e idempotência', () => {
  it('reutiliza o domínio Ativos sem inferir titular/período do filename e sem duplicar na reimportação', async () => {
    const bytes = await construirAtivosOoxmlSintetico()
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)

    const primeira = await processar(bytes, 'Ativos TITULAR-INVENTADO 30-04-2026.xlsx')
    expect(primeira.reconhecido).toBe(true)
    if (!primeira.reconhecido || primeira.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    expect(primeira.precisaCompetenciaDeclarada).toBe(true)
    expect(primeira.capacidades).toEqual([
      expect.objectContaining({ capacidade: 'posicao', sucesso: true, quantidadePreparada: 2, reaproveitado: false })
    ])
    expect(primeira.documentoFisicoId).toBeTruthy()

    const todasAntes = await listarPosicoesConfirmadas(opened.db)
    expect(todasAntes).toHaveLength(2)
    expect(todasAntes.every((posicao) => posicao.titular === null)).toBe(true)
    expect(todasAntes.every((posicao) => posicao.periodoAno === null && posicao.periodoMes === null)).toBe(true)
    expect(await listarPosicoesConfirmadas(opened.db, { ano: 2026, mes: 4 })).toHaveLength(0)

    const snapshotAposPrimeira = snapshotPersistencia()
    const segunda = await processar(bytes, 'Ativos OUTRO-TITULAR 31-12-2099.xlsx')
    expect(segunda.reconhecido).toBe(true)
    if (!segunda.reconhecido || segunda.modelo !== 'multi-capacidade') return expect.fail('esperava multi-capacidade')
    expect(segunda.capacidades).toEqual([
      expect.objectContaining({ capacidade: 'posicao', sucesso: true, quantidadePreparada: 2, reaproveitado: true })
    ])
    expect(snapshotPersistencia()).toEqual(snapshotAposPrimeira)

    const declaracao = await declararCompetencia(opened.db, primeira.documentoFisicoId!, 0, { ano: 2026, mes: 4 })
    expect(declaracao).toMatchObject({ sucesso: true, versao: 1, alterado: true })
    const abril = await listarPosicoesConfirmadas(opened.db, { ano: 2026, mes: 4 })
    expect(abril).toHaveLength(2)
    expect(abril.every((posicao) => posicao.periodoAno === 2026 && posicao.periodoMes === 4)).toBe(true)
    expect(abril.every((posicao) => posicao.titular === null)).toBe(true)
  })
})
