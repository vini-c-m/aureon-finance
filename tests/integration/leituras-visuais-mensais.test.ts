import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { closeDatabase, openDatabase, type OpenedDatabase } from '../../app/persistence/database.js'
import { criarProcessadorComPersistencia } from '../../app/application/processar-documento.js'
import { obterFinanceiroMensal } from '../../app/application/financeiro-mensal.js'
import { montarDespesasPorDia, montarFluxoDoDinheiro, obterDespesasPorDia, obterFluxoDoDinheiro, diaDoMesConsultado, motivoForaDoMes } from '../../app/application/leituras-visuais-mensais.js'
import { confirmarItem } from '../../app/persistence/repositorio-promocao.js'
import { buscarItensPropostos } from '../../app/persistence/repositorio-decisao.js'
import { corrigirClassificacao } from '../../app/persistence/repositorio-classificacao.js'
import { listarTransacoesConfirmadas } from '../../app/persistence/repositorio-consulta.js'
import { construirBancoASintetico } from '../unit/ingestion/banco-a/fixtures.js'

/**
 * Calendário de gastos e Fluxo do dinheiro: os dois read-models ADITIVOS fecham em centavos com o resumo mensal que já existe e nunca o alteram.
 * Dados 100% sintéticos (banco disposable).
 */
let tempDir: string
let opened: OpenedDatabase
beforeEach(() => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aureon-visuais-'))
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

async function confirmarBancoA(linhas: ReadonlyArray<ReadonlyArray<string>>): Promise<void> {
  await criarProcessadorComPersistencia(opened.db)(await construirBancoASintetico(linhas))
  for (const item of await buscarItensPropostos(opened.db)) await confirmarItem(opened.db, item.itemPropostoId)
}

async function classificar(valor: string, campos: Parameters<typeof corrigirClassificacao>[3]): Promise<void> {
  const t = (await listarTransacoesConfirmadas(opened.db)).find((x) => x.valor === valor)!
  await corrigirClassificacao(opened.db, t.id, t.versao, campos)
}

const MES = { ano: 2026, mes: 3 }

async function semearMes(): Promise<void> {
  await confirmarBancoA([
    ['02/03/2026', 'Mercado Exemplo', 'X', '1', '-120,35', 'Saída'],
    ['02/03/2026', 'Padaria Modelo', 'X', '2', '-30,10', 'Saída'],
    ['15/03/2026', 'Restaurante Fictício', 'X', '3', '-80,00', 'Saída'],
    ['20/03/2026', 'Sem classificação', 'X', '4', '-11,11', 'Saída'],
    ['05/03/2026', 'Crédito diverso', 'X', '5', '1000,00', 'Entrada'],
    ['07/03/2026', 'Pagamento de fatura', 'X', '6', '-300,00', 'Saída'],
    ['08/03/2026', 'Transferência própria', 'X', '7', '-200,00', 'Saída']
  ])
  await classificar('-120.35', { categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Mercado' } })
  await classificar('-30.10', { categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Padaria' } })
  await classificar('-80.00', { categoria: { acao: 'definir', valor: 'Alimentação' }, subcategoria: { acao: 'definir', valor: 'Restaurantes' } })
  await classificar('-300.00', { tipoEconomico: { acao: 'definir', valor: 'PagamentoFatura' } })
  await classificar('-200.00', { tipoEconomico: { acao: 'definir', valor: 'TransferenciaInterna' } })
}

const centavos = (texto: string) => Math.round(Number(texto) * 100)

describe('leituras visuais mensais — reconciliação em centavos com o resumo mensal', () => {
  it('Σ dias + fora do calendário = Σ despesas por categoria; os dias caem na data do documento', async () => {
    await semearMes()
    const resumo = await obterFinanceiroMensal(opened.db, MES)
    const dias = await obterDespesasPorDia(opened.db, MES)
    const somaCategorias = resumo.despesasPorCategoria.reduce((s, c) => s + centavos(c.valor), 0)
    expect(somaCategorias).toBe(23045)
    const somaDias = dias.dias.reduce((s, d) => s + d.centavos, 0)
    expect(somaDias + dias.foraDoCalendario.centavos).toBe(somaCategorias)
    expect(dias.totalConsumoCentavos).toBe(somaCategorias)
    expect(dias.foraDoCalendario).toEqual({ quantidade: 0, centavos: 0, motivos: [] })
    expect(dias.dias.map((d) => [d.data, d.centavos, d.quantidade])).toEqual([
      ['2026-03-02', 15045, 2],
      ['2026-03-15', 8000, 1]
    ])
    expect(dias.temCobertura).toBe(resumo.temCobertura)
    // PagamentoFatura, TransferenciaInterna e a saída sem categoria NÃO são consumo do calendário.
    expect(dias.dias.flatMap((d) => d.itens).every((i) => i.categoria === 'Alimentação')).toBe(true)
  })

  it('fluxo: origens = Entradas, destinos = Saídas, resultado = fluxo.resultadoValor; exclusões só informativas; sem categoria declarada', async () => {
    await semearMes()
    const resumo = await obterFinanceiroMensal(opened.db, MES)
    const fluxo = await obterFluxoDoDinheiro(opened.db, MES)
    expect(fluxo.entradasCentavos).toBe(centavos(resumo.fluxo.entradasValor))
    expect(fluxo.saidasCentavos).toBe(centavos(resumo.fluxo.saidasValor))
    expect(fluxo.resultadoCentavos).toBe(centavos(resumo.fluxo.resultadoValor))
    expect(fluxo.origens.reduce((s, o) => s + o.centavos, 0)).toBe(fluxo.entradasCentavos)
    expect(fluxo.destinos.reduce((s, d) => s + d.centavos, 0)).toBe(fluxo.saidasCentavos)
    expect(fluxo.fechaEmCentavos).toBe(true)
    expect(fluxo.destinos.find((d) => d.id === 'categoria' && d.categoria === 'Alimentação')?.centavos).toBe(23045)
    expect(fluxo.destinos.find((d) => d.id === 'saidas-sem-categoria')?.centavos).toBe(1111)
    expect(fluxo.foraDoFluxo.map((f) => f.motivo).sort()).toEqual(['PagamentoFatura', 'TransferenciaInterna'])
    // o resumo mensal não muda por ter sido lido de novo depois das leituras novas (nenhum efeito colateral)
    expect(await obterFinanceiroMensal(opened.db, MES)).toEqual(resumo)
  })

  it('mês sem nenhuma fonte: ausência declarada, nunca zero fabricado', async () => {
    await semearMes()
    const dias = await obterDespesasPorDia(opened.db, { ano: 2026, mes: 7 })
    expect(dias.temCobertura).toBe(false)
    expect(dias.dias).toEqual([])
    const fluxo = await obterFluxoDoDinheiro(opened.db, { ano: 2026, mes: 7 })
    expect(fluxo.temCobertura).toBe(false)
    expect(fluxo.origens).toEqual([])
    expect(fluxo.destinos).toEqual([])
  })
})

describe('leituras visuais mensais — funções puras', () => {
  const periodo = { ano: 2026, mes: 3 }
  const fontes = { noMes: [], naBase: [], ausentesNoMes: [] }
  const base = { valorPrincipalCentavos: -1000, direcaoObservada: 'saida' as const, origemTipo: 'lancamento-banco-a', categoria: 'Lazer', subcategoria: null, tipoEconomico: null, parcelaFatura: null, descricao: 'x', finalidadeNaoIdentificada: null }

  it('diaDoMesConsultado: só data real dentro do mês; fora do mês, ilegível ou inexistente vira null', () => {
    expect(diaDoMesConsultado('2026-03-09', periodo)).toBe(9)
    expect(diaDoMesConsultado('09/03/2026', periodo)).toBe(9)
    expect(diaDoMesConsultado('2026-02-28', periodo)).toBeNull()
    expect(diaDoMesConsultado('2026-02-30', periodo)).toBeNull()
    expect(diaDoMesConsultado('15/03', periodo)).toBeNull()
    expect(diaDoMesConsultado('undefined', periodo)).toBeNull()
  })

  it('compra com data fora do mês de competência vai para foraDoCalendario, nunca para um dia inventado; a soma fecha', () => {
    const r = montarDespesasPorDia(
      [
        { ...base, dataDocumento: '2026-03-04' },
        { ...base, valorPrincipalCentavos: -2500, dataDocumento: '2026-02-25' },
        { ...base, valorPrincipalCentavos: -700, dataDocumento: '15/03' }
      ],
      periodo,
      true,
      fontes
    )
    expect(r.dias).toHaveLength(1)
    expect(r.dias[0]!.centavos).toBe(1000)
    expect(r.foraDoCalendario.quantidade).toBe(2)
    expect(r.foraDoCalendario.centavos).toBe(3200)
    // motivos separados e somando exatamente o total fora; a data é mostrada como o documento a imprime
    expect(r.foraDoCalendario.motivos.map((m) => [m.motivo, m.quantidade, m.centavos])).toEqual([
      ['documento-sem-ano', 1, 700],
      ['compra-de-mes-anterior', 1, 2500]
    ])
    expect(r.foraDoCalendario.motivos.reduce((s, m) => s + m.centavos, 0)).toBe(r.foraDoCalendario.centavos)
    expect(r.foraDoCalendario.motivos[0]!.itens[0]!.dataDocumento).toBe('15/03')
    expect(r.foraDoCalendario.motivos[1]!.itens[0]!.dataDocumento).toBe('2026-02-25')
    expect(r.totalConsumoCentavos).toBe(4200)
  })

  it('PIX/TED sem finalidade fica fora do calendário e é declarado à parte', () => {
    const r = montarDespesasPorDia([{ ...base, dataDocumento: '2026-03-04', finalidadeNaoIdentificada: 'sem-finalidade' }], periodo, true, fontes)
    expect(r.dias).toEqual([])
    expect(r.semFinalidade).toEqual({ quantidade: 1, centavos: 1000 })
  })

  it('fluxo: saídas acima das entradas fecham, com resultado negativo (a UI mostra a diferença como aritmética, não origem)', () => {
    const f = montarFluxoDoDinheiro(
      [
        { ...base, valorPrincipalCentavos: 50000, direcaoObservada: 'entrada', categoria: 'Receitas', subcategoria: 'Salário', dataDocumento: '2026-03-05' },
        { ...base, valorPrincipalCentavos: -80000, dataDocumento: '2026-03-06' }
      ],
      periodo,
      true,
      fontes
    )
    expect(f.entradasCentavos).toBe(50000)
    expect(f.saidasCentavos).toBe(80000)
    expect(f.resultadoCentavos).toBe(-30000)
    expect(f.origens).toEqual([{ id: 'salario', quantidade: 1, centavos: 50000 }])
    expect(f.fechaEmCentavos).toBe(true)
  })

  it('motivoForaDoMes: só descreve — sem ano, mês anterior, e o resto (posterior ou ilegível); nunca completa o ano', () => {
    expect(motivoForaDoMes('15/03', periodo)).toBe('documento-sem-ano')
    expect(motivoForaDoMes('5/3', periodo)).toBe('documento-sem-ano')
    expect(motivoForaDoMes('2026-02-28', periodo)).toBe('compra-de-mes-anterior')
    expect(motivoForaDoMes('31/12/2025', periodo)).toBe('compra-de-mes-anterior')
    expect(motivoForaDoMes('2026-04-02', periodo)).toBe('outra-data')
    expect(motivoForaDoMes('2026-02-30', periodo)).toBe('outra-data')
    expect(motivoForaDoMes('undefined', periodo)).toBe('outra-data')
  })
})
