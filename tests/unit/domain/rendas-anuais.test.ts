import { describe, expect, it } from 'vitest'
import { derivarAnosCobertos, calcularProventosAnuais, calcularResultadoRealizadoAnual, derivarAnosDisponiveis } from '../../../app/domain/rendas-anuais.js'
import type { RendaParaAgregacao } from '../../../app/domain/rendas-recebidas.js'
import type { OperacaoResultadoRealizadoParaAgregacao } from '../../../app/domain/resultado-realizado.js'

const renda = (dataCredito: string, natureza: string, valorCentavos: number, ticker: string | null = 'TEST3', linha = 1): RendaParaAgregacao => ({
  documentoFisicoId: 'd',
  linha,
  dataCredito,
  natureza,
  valorCentavos,
  ticker,
  descricaoOriginal: 'x',
  processamentoDesatualizado: false
})
const cobertura = (inicio: string, fim: string, contaId = 'c1') => ({ contaId, inicio, fim })
const ANO_TODO = [cobertura('2026-01-01', '2026-12-31')]

describe('Proventos anuais', () => {
  it('soma em centavos exatos por mês, grupo (JCP em Dividendos, natureza preservada) e ativo', () => {
    const p = calcularProventosAnuais(
      2026,
      [renda('2026-01-10', 'Dividendo', 1010), renda('2026-01-11', 'JurosSobreCapital', 2020), renda('2026-03-05', 'RendimentoFii', 5, 'TSTF11'), renda('2026-03-06', 'Dividendo', 1)],
      ANO_TODO
    )
    expect(p.totalCentavos).toBe(3036)
    expect(p.quantidade).toBe(4)
    expect(p.porGrupo.map((g) => [g.grupo, g.totalCentavos])).toEqual([
      ['Dividendos', 3031],
      ['RendimentosFii', 5]
    ])
    expect(p.porGrupo[0]!.porNatureza.map((n) => [n.natureza, n.totalCentavos])).toEqual([
      ['Dividendo', 1011],
      ['JurosSobreCapital', 2020]
    ])
    expect(p.porAtivo.map((a) => [a.ativo, a.totalCentavos, a.quantidade])).toEqual([
      [{ tipo: 'ticker', ticker: 'TEST3' }, 3031, 3],
      [{ tipo: 'ticker', ticker: 'TSTF11' }, 5, 1]
    ])
    expect(p.meses[0]).toMatchObject({ estado: 'com-renda', totalCentavos: 3030 })
  })

  it('zero só com cobertura completa; sem cobertura o mês é "sem-cobertura" com total null (ausência ≠ zero)', () => {
    const p = calcularProventosAnuais(2026, [renda('2026-02-10', 'Dividendo', 100)], [cobertura('2026-02-01', '2026-03-31')])
    expect(p.meses[0]).toMatchObject({ mes: 1, estado: 'sem-cobertura', totalCentavos: null })
    expect(p.meses[1]).toMatchObject({ mes: 2, estado: 'com-renda', totalCentavos: 100 })
    expect(p.meses[2]).toMatchObject({ mes: 3, estado: 'zero-legitimo', totalCentavos: 0 })
    expect(p.meses[3]).toMatchObject({ estado: 'sem-cobertura', totalCentavos: null })
  })

  it('só é "ano completo" com os 12 meses cobertos; do contrário o total é parcial e a contagem de meses cobertos aparece', () => {
    expect(calcularProventosAnuais(2026, [renda('2026-05-10', 'Dividendo', 100)], ANO_TODO)).toMatchObject({ anoCompleto: true, mesesComCoberturaCompleta: 12 })
    const parcial = calcularProventosAnuais(2026, [renda('2026-05-10', 'Dividendo', 100)], [cobertura('2026-04-01', '2026-06-30')])
    expect(parcial).toMatchObject({ anoCompleto: false, mesesComCoberturaCompleta: 3, totalCentavos: 100 })
  })

  it('duas contas: cobertura completa exige as duas; ocorrências idênticas no mesmo dia continuam distintas', () => {
    const p = calcularProventosAnuais(
      2026,
      [renda('2026-01-10', 'Dividendo', 100, 'A', 1), renda('2026-01-10', 'Dividendo', 100, 'A', 2)],
      [cobertura('2026-01-01', '2026-12-31', 'c1'), cobertura('2026-06-01', '2026-12-31', 'c2')]
    )
    expect(p.totalCentavos).toBe(200)
    expect(p.meses[0]!.cobertura.estado).toBe('parcial')
    expect(p.meses[7]!.cobertura.estado).toBe('completa')
    expect(p.anoCompleto).toBe(false)
  })

  it('créditos de outro ano não entram; natureza fora do contrato é erro explícito (nunca agrupada por adivinhação)', () => {
    expect(calcularProventosAnuais(2026, [renda('2025-12-31', 'Dividendo', 999)], ANO_TODO).totalCentavos).toBe(0)
    expect(() => calcularProventosAnuais(2026, [renda('2026-01-10', 'AluguelBruto', 1)], ANO_TODO)).toThrow()
  })

  it('ativo sem ticker usa a identificação textual da fonte, sem inferir ticker', () => {
    const p = calcularProventosAnuais(2026, [renda('2026-01-10', 'RendimentoFii', 5, null)], ANO_TODO)
    expect(p.porAtivo[0]!.ativo).toEqual({ tipo: 'sem-ticker', identificacao: 'x' })
  })
})

const op = (data: string, tipo: string, resultadoCentavos: number, id = 1): OperacaoResultadoRealizadoParaAgregacao => ({
  id,
  ativo: 'ATV',
  operacao: 'Vendido',
  data,
  tipo,
  corretora: 'C',
  resultadoCentavos,
  percentualResultado: 0
})

describe('Resultado Realizado anual', () => {
  it('soma ganhos, perdas (magnitude) e líquido em centavos; por tipo VERBATIM, sem mapear Opções/Ações', () => {
    const r = calcularResultadoRealizadoAnual(2026, [op('2026-01-05', 'Opções', 1000, 1), op('2026-01-06', 'Opções', -400, 2), op('2026-07-01', 'Ações', 250, 3), op('2025-12-31', 'Ações', 9999, 4)])
    expect(r).toMatchObject({ resultadoLiquidoCentavos: 850, ganhosRealizadosCentavos: 1250, perdasRealizadasCentavos: 400, quantidadeOperacoes: 3 })
    expect(r.resultadoLiquidoCentavos).toBe(r.ganhosRealizadosCentavos - r.perdasRealizadasCentavos)
    expect(r.porTipo.map((t) => [t.tipo, t.resultadoLiquidoCentavos])).toEqual([
      ['Ações', 250],
      ['Opções', 600]
    ])
  })

  it('mês sem operação é null (não é zero declarado); ano sem operação tem quantidade 0', () => {
    const r = calcularResultadoRealizadoAnual(2026, [op('2026-03-05', 'Ações', 0)])
    expect(r.meses[2]).toMatchObject({ resultadoLiquidoCentavos: 0, quantidade: 1 }) // zero DECLARADO pela fonte
    expect(r.meses[0]).toMatchObject({ resultadoLiquidoCentavos: null, quantidade: 0 })
    expect(calcularResultadoRealizadoAnual(2030, [op('2026-03-05', 'Ações', 5)]).quantidadeOperacoes).toBe(0)
  })
})

describe('derivarAnosDisponiveis', () => {
  it('só anos com evidência, ordenados, sem fabricar ano intermediário', () => {
    expect(derivarAnosDisponiveis(['2026-01-01', '2024-05-05', '2026-12-31', 'lixo'])).toEqual([2024, 2026])
  })
})

describe('derivarAnosCobertos', () => {
  it('anos tocados por extrato vigente, inclusive os intermediários; intervalo inválido é ignorado', () => {
    expect(derivarAnosCobertos([{ inicio: '2025-11-01', fim: '2027-02-28' }, { inicio: '2026-05-01', fim: '2026-05-31' }])).toEqual([2025, 2026, 2027])
    expect(derivarAnosCobertos([{ inicio: '2026-05-01', fim: '2025-01-01' }, { inicio: 'x', fim: 'y' }])).toEqual([])
    expect(derivarAnosCobertos([])).toEqual([])
  })
})
