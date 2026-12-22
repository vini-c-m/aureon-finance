import { describe, expect, it, afterEach, beforeEach } from 'vitest'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openDatabase, closeDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { obterResumoHome } from '../../app/application/home.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'
import type { TipoEconomico } from '../../app/domain/classificacao.js'

/**
 * Agrupamento de "Despesas por categoria" × "Outras movimentações" segue o contrato: só os tipos
 * que EXCLUEM do fluxo (PagamentoFatura, TransferenciaInterna, Estorno, Aporte, Resgate) são "outras
 * movimentações". `Despesa` explícito é Saída e mostra a categoria; `Receita` explícita é Entrada e nunca
 * é despesa nem "outra movimentação". Entradas/Saídas/Resultado não mudam com o agrupamento.
 */

let tempDir: string
let opened: OpenedDatabase

beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-distribuicao-tipo-'))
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

async function classificar(valor: string, tipoEconomico: TipoEconomico | null, categoria: string | null): Promise<void> {
  const transacao = (await listarTransacoesConfirmadas(opened.db)).find((t) => t.valor === valor)!
  await corrigirClassificacao(opened.db, transacao.id, transacao.versao, {
    ...(tipoEconomico ? { tipoEconomico: { acao: 'definir' as const, valor: tipoEconomico } } : {}),
    ...(categoria ? { categoria: { acao: 'definir' as const, valor: categoria }, subcategoria: { acao: 'definir' as const, valor: categoria } } : {})
  })
}

async function montarMes(): Promise<void> {
  const processar = criarProcessadorComPersistencia(opened.db)
  await processar(
    await construirBancoASintetico([
      ['02/03/2026', 'Compra Despesa', 'X', '1', '-50,00', 'Saída'],
      ['03/03/2026', 'Credito Receita', 'X', '2', '1.200,00', 'Entrada'],
      ['04/03/2026', 'Pagamento cartao', 'X', '3', '-30,00', 'Saída'],
      ['05/03/2026', 'Compra sem tipo', 'X', '4', '-20,00', 'Saída']
    ])
  )
  for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
  await classificar('-50.00', 'Despesa', 'Alimentação')
  await classificar('1200.00', 'Receita', 'Receitas')
  await classificar('-30.00', 'PagamentoFatura', 'Pagamento de Cartões')
  await classificar('-20.00', null, 'Lazer')
}

describe('distribuição por Tipo Econômico — Despesa/Receita explícitas seguem o contrato canônico', () => {
  it('Financeiro: Despesa com categoria aparece em "Despesas por categoria"; só o tipo excluído é "outra movimentação"; Receita não é despesa nem "outra"', async () => {
    await montarMes()
    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })

    expect(marco.despesasPorCategoria).toEqual([
      { categoria: 'Alimentação', quantidade: 1, valor: '50.00' },
      { categoria: 'Lazer', quantidade: 1, valor: '20.00' }
    ])
    expect(marco.outrasMovimentacoes).toEqual([{ tipoEconomico: 'PagamentoFatura', quantidade: 1, valor: '30.00' }])
    // Entradas, Saídas e Resultado: idênticos ao contrato, independentes do agrupamento.
    expect(marco.fluxo.entradasValor).toBe('1200.00')
    expect(marco.fluxo.entradasQuantidade).toBe(1)
    expect(marco.fluxo.saidasValor).toBe('70.00')
    expect(marco.fluxo.saidasQuantidade).toBe(2)
    expect(marco.fluxo.resultadoValor).toBe('1130.00')
    // Aureon Insights: a maior despesa individual vem do MESMO consumo — o pagamento de fatura (R$ 30) e a entrada (R$ 1.200) nunca disputam.
    expect(marco.maiorDespesa).toEqual({ descricao: 'Compra Despesa', valor: '50.00' })
    // Mapa de concentração (T-2): a repartição por subcategoria é uma partição exata de "Despesas por categoria" (mesmos centavos e mesmas quantidades),
    // e nada fora do consumo (fatura, receita) aparece nela.
    const subs = marco.despesasPorSubcategoria!
    const centavos = (v: string) => Math.round(Number(v) * 100)
    for (const c of marco.despesasPorCategoria) {
      const doGrupo = subs.filter((s) => s.categoria === c.categoria)
      expect(doGrupo.reduce((t, s) => t + centavos(s.valor), 0), `soma das subcategorias de ${c.categoria}`).toBe(centavos(c.valor))
      expect(doGrupo.reduce((t, s) => t + s.quantidade, 0)).toBe(c.quantidade)
    }
    expect(subs.map((s) => s.categoria).sort()).toEqual(marco.despesasPorCategoria.map((c) => c.categoria).sort())
  })

  it('Home: mesmo agrupamento e mesmos totais', async () => {
    await montarMes()
    const resumo = await obterResumoHome(opened.db)

    expect(resumo.distribuicaoCategorias).toEqual([
      { categoria: 'Alimentação', quantidade: 1, valor: '50.00' },
      { categoria: 'Lazer', quantidade: 1, valor: '20.00' }
    ])
    expect(resumo.distribuicaoOutrasMovimentacoes).toEqual([{ tipoEconomico: 'PagamentoFatura', quantidade: 1, valor: '30.00' }])
    expect(resumo.entradasValor).toBe('1200.00')
    expect(resumo.entradasObservadas).toBe(1)
    expect(resumo.saidasValor).toBe('70.00')
    expect(resumo.saidasObservadas).toBe(2)
  })

  it('Despesa explícita SEM categoria continua Saída, mas não inventa categoria', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['02/03/2026', 'Compra Despesa', 'X', '1', '-50,00', 'Saída']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    await classificar('-50.00', 'Despesa', null)

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.fluxo.saidasValor).toBe('50.00')
    expect(marco.despesasPorCategoria).toEqual([])
    expect(marco.outrasMovimentacoes).toEqual([])
    expect(marco.maiorDespesa).toBeNull() // sem consumo categorizado: nada fabricado
  })

  it('Receita explícita com categoria nunca vira despesa por categoria (nem entra em "outras movimentações")', async () => {
    const processar = criarProcessadorComPersistencia(opened.db)
    await processar(await construirBancoASintetico([['03/03/2026', 'Credito Receita', 'X', '2', '1.200,00', 'Entrada']]))
    for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
    await classificar('1200.00', 'Receita', 'Receitas')

    const marco = await obterFinanceiroMensal(opened.db, { ano: 2026, mes: 3 })
    expect(marco.despesasPorCategoria).toEqual([])
    expect(marco.outrasMovimentacoes).toEqual([])
    expect(marco.fluxo.entradasValor).toBe('1200.00')
    expect(marco.fluxo.saidasValor).toBe('0.00')
    expect(marco.fluxo.resultadoValor).toBe('1200.00')
  })
})
