import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { promoverItensElegiveis } from '../../app/application/promover-pendentes.js'
import { listarResumosDocumentos } from '../../app/persistence/repositorio-documentos.js'
import { identificarDocumentoFisico } from '../../app/domain/documento-fisico.js'
import { construirBancoASintetico, LINHA_SALDO_ANTERIOR } from '../unit/ingestion/banco-a/fixtures.js'
import { construirBtgSintetico } from '../unit/ingestion/btg/fixtures.js'

/**
 * Histórico de documentos + resumo pós-upload (V1 UX premium). Cobre
 * exatamente os cenários pedidos: nome original persistido, range de
 * período de um documento com várias datas (nunca "1 documento = 1 mês"),
 * BTG posição sem período (sem data na evidência), reapresentação nunca
 * duplica nem sobrescreve o nome original.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-repositorio-documentos-'))
  opened = openDatabase(path.join(tempDir, 'aureon.db'))
})

afterEach(async () => {
  await closeDatabase(opened)
  if (existsSync(tempDir)) {
    try {
      rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch (error) {
      console.warn(`[teste] não foi possível limpar ${tempDir}: ${(error as Error).message}`)
    }
  }
})

describe('repositorio-documentos — listarResumosDocumentos (V1 UX premium)', () => {
  it('documento Banco A: nome original, formato, período de um único mês, sem finalidade (categoria ainda não atribuída)', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['02/03/2026', 'Compra Teste', 'Detalhe', '1', '-50,00', 'Saída']])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes, 'Extrato Banco A - Março.xlsx')
    await promoverItensElegiveis(opened.db)

    const [resumo] = await listarResumosDocumentos(opened.db)
    expect(resumo).toBeDefined()
    expect(resumo!.nomeArquivoOriginal).toBe('Extrato Banco A - Março.xlsx')
    expect(resumo!.formato).toBe('banco-a')
    expect(resumo!.quantidadeMovimentacoes).toBe(1)
    expect(resumo!.movimentacoesComFinalidade).toBe(0)
    expect(resumo!.movimentacoesSemFinalidade).toBe(1)
    expect(resumo!.periodo).toEqual({ inicio: { ano: 2026, mes: 3 }, fim: { ano: 2026, mes: 3 } })
  })

  it('documento com movimentações em meses diferentes: range de período nunca assume 1 documento = 1 mês', async () => {
    const bytes = await construirBancoASintetico([
      LINHA_SALDO_ANTERIOR,
      ['15/01/2026', 'Compra Janeiro', 'Detalhe', '1', '-10,00', 'Saída'],
      ['20/07/2026', 'Compra Julho', 'Detalhe', '2', '-20,00', 'Saída']
    ])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes, 'Extrato Jan a Jul.xlsx')
    await promoverItensElegiveis(opened.db)

    const [resumo] = await listarResumosDocumentos(opened.db)
    expect(resumo!.quantidadeMovimentacoes).toBe(2)
    expect(resumo!.periodo).toEqual({ inicio: { ano: 2026, mes: 1 }, fim: { ano: 2026, mes: 7 } })
  })

  it('BTG posição e receita: nunca contribuem período — posição não tem data, receita (Valores em Trânsito) só tem liquidação futura/agendada', async () => {
    const bytes = await construirBtgSintetico({
      linhasPosicao: [{ codigo: 'AAAA3', acao: 'A', qtde: 1, precoFechamento: 1, precoMedio: 1, saldoBruto: 1 }],
      linhasTransito: [{ data: new Date(2026, 2, 10), descricao: 'DIVIDENDOS - A', valor: 5 }]
    })
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes, 'BTG Teste Mar-2026.xlsx')
    await promoverItensElegiveis(opened.db)

    const [resumo] = await listarResumosDocumentos(opened.db)
    expect(resumo!.quantidadePosicoes).toBe(1)
    expect(resumo!.quantidadeReceitas).toBe(1)
    // Correção pós-demo: a dataLiquidacao da receita BTG é sempre uma liquidação agendada/futura
    // (aba "Valores em Trânsito" — proventos anunciados, ainda não creditados na data do
    // documento), nunca um evento observado no mês. Nem posição nem receita contribuem período
    // aqui — nenhuma entidade confirmada tem evidência COMPATÍVEL com navegação mensal.
    expect(resumo!.periodo).toBeNull()
  })

  it('reapresentação do mesmo documento não duplica card nem sobrescreve o nome original', async () => {
    const bytes = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['02/03/2026', 'Compra Teste', 'Detalhe', '1', '-50,00', 'Saída']])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytes, 'Nome Original.xlsx')
    await promoverItensElegiveis(opened.db)
    await processar(bytes, 'Nome Diferente Na Segunda Vez.xlsx')
    await promoverItensElegiveis(opened.db)

    const resumos = await listarResumosDocumentos(opened.db)
    expect(resumos).toHaveLength(1)
    expect(resumos[0]!.nomeArquivoOriginal).toBe('Nome Original.xlsx')
    expect(resumos[0]!.quantidadeMovimentacoes).toBe(1)
  })

  it('filtra por documentoFisicoId quando informado (uso: enriquecer só o upload recém-concluído)', async () => {
    const bytesA = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['02/03/2026', 'Compra A', 'Detalhe', '1', '-1,00', 'Saída']])
    const bytesB = await construirBancoASintetico([LINHA_SALDO_ANTERIOR, ['02/04/2026', 'Compra B', 'Detalhe', '2', '-2,00', 'Saída']])
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(bytesA, 'A.xlsx')
    await processar(bytesB, 'B.xlsx')
    await promoverItensElegiveis(opened.db)

    const idA = identificarDocumentoFisico(bytesA).id
    const resumos = await listarResumosDocumentos(opened.db, [idA])
    expect(resumos).toHaveLength(1)
    expect(resumos[0]!.nomeArquivoOriginal).toBe('A.xlsx')
  })

  it('sem nenhum documento processado: lista vazia', async () => {
    const resumos = await listarResumosDocumentos(opened.db)
    expect(resumos).toEqual([])
  })
})
