import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { criarProcessadorComPromocaoAutomatica } from '../../app/application/processar-documento-completo.js'
import { obterResumoCarteiraMensal } from '../../app/application/resumo-carteira.js'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { declararCompetencia } from '../../app/persistence/repositorio-competencia.js'
import { listarPosicoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirAtivosQuantidadeSintetico } from '../unit/ingestion/ativos/fixtures.js'

let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-quantidade-'))
  opened = openDatabase(path.join(tempDir, 'teste.db'))
})
afterEach(async () => {
  await closeDatabase(opened)
  rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('quantidade Ativos — documento até consulta e equivalência entre exportações', () => {
  it.each([
    ['html', '-0.01'], ['html', '-0,01'], ['ooxml', '-0.01'], ['ooxml', -0.01]
  ] as const)('%s com quantidade %s preserva o fato e os valores declarados até a consulta', async (formato, quantidade) => {
    const processar = criarProcessadorComPromocaoAutomatica(opened.db)
    const primeiro = await processar(await construirAtivosQuantidadeSintetico(quantidade, formato), `sintetico.${formato === 'html' ? 'xls' : 'xlsx'}`)
    expect(primeiro).toMatchObject({ reconhecido: true })
    if (!primeiro.reconhecido || primeiro.modelo !== 'multi-capacidade') return expect.fail('documento não reconhecido')
    for (const tabela of ['registro_extraido', 'item_proposto'] as const) {
      const linhas = await opened.db.selectFrom(tabela).select('payload_json').execute()
      expect(linhas).toHaveLength(1)
      expect(JSON.parse(linhas[0]!.payload_json)).toMatchObject({ quantidade: -0.01, valorAtual: -150, valorInvestido: -120, ganho: -29.99, percentualGanho: -25.55 })
    }
    const entidade = await opened.db.selectFrom('entidade_definitiva').selectAll().executeTakeFirstOrThrow()
    expect(entidade.valor_principal_centavos).toBe(-15000)
    expect(JSON.parse(entidade.payload_json)).toMatchObject({ quantidade: -0.01, valorInvestidoCentavos: -12000, ganhoCentavos: -2999, percentualGanho: -25.55 })

    // A mesma posição reapresentada em HTML, OOXML textual e OOXML numérico não vira novos fatos.
    for (const [outraQuantidade, outroFormato] of [['-0,01', 'html'], ['-0.01', 'ooxml'], [-0.01, 'ooxml']] as const) {
      const resultado = await processar(await construirAtivosQuantidadeSintetico(outraQuantidade, outroFormato), `reexportacao.${outroFormato === 'html' ? 'xls' : 'xlsx'}`)
      expect(resultado.reconhecido).toBe(true)
      if (!resultado.reconhecido || resultado.modelo !== 'multi-capacidade') return expect.fail('esperava Ativos')
      expect(resultado.capacidades).toEqual([expect.objectContaining({ sucesso: true, reaproveitado: true })])
    }
    expect(await opened.db.selectFrom('item_proposto').select('id').execute()).toHaveLength(1)
    expect(await opened.db.selectFrom('entidade_definitiva').select('id').execute()).toHaveLength(1)
    expect(await declararCompetencia(opened.db, primeiro.documentoFisicoId!, 0, { ano: 2026, mes: 3 })).toMatchObject({ sucesso: true })
    const posicoes = await listarPosicoesConfirmadas(opened.db)
    expect(posicoes[0]).toMatchObject({ quantidade: -0.01, saldoBruto: '-150.00', valorAplicado: '-120.00', ganho: '-29.99', percentualGanho: -25.55 })
    const resumo = await obterResumoCarteiraMensal(opened.db, { ano: 2026, mes: 3 })
    expect(resumo.patrimonioTotal).toMatchObject({ disponivel: true, total: '-150.00' })
    expect(resumo.fontes.find((f) => f.origem === 'Ativos')!.composicaoPorCategoria).toEqual([
      expect.objectContaining({ valor: '-150.00', percentualDentroDaFonte: 100 })
    ])
  })
})
