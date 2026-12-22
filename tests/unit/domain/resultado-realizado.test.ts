import { describe, expect, it } from 'vitest'
import {
  calcularResultadoRealizadoMensal,
  derivarPeriodosDisponiveis,
  filtrarOperacoesPorPeriodo,
  agruparResultadoRealizadoPorTipo,
  type OperacaoResultadoRealizadoParaAgregacao
} from '../../../app/domain/resultado-realizado.js'

function operacao(overrides: Partial<OperacaoResultadoRealizadoParaAgregacao> & { data: string; resultadoCentavos: number }): OperacaoResultadoRealizadoParaAgregacao {
  return {
    id: overrides.id ?? Math.floor(Math.random() * 1_000_000),
    ativo: overrides.ativo ?? 'TESTE',
    operacao: overrides.operacao ?? 'Comprado',
    tipo: overrides.tipo ?? 'Ações',
    corretora: overrides.corretora ?? 'XP',
    percentualResultado: overrides.percentualResultado ?? 0,
    ...overrides
  }
}

describe('resultado-realizado — domínio puro (soma inteira em centavos, nunca float)', () => {
  it('filtrarOperacoesPorPeriodo: só operações cuja Data cai no mês/ano pedido', () => {
    const operacoes = [
      operacao({ data: '2026-03-05', resultadoCentavos: 100 }),
      operacao({ data: '2026-03-31', resultadoCentavos: 200 }),
      operacao({ data: '2026-04-01', resultadoCentavos: 300 })
    ]
    const marco = filtrarOperacoesPorPeriodo(operacoes, { ano: 2026, mes: 3 })
    expect(marco).toHaveLength(2)
    expect(marco.map((o) => o.resultadoCentavos)).toEqual([100, 200])
  })

  it('resultado líquido é soma algébrica inteira exata (centavos), nunca float', () => {
    const operacoes = [
      operacao({ data: '2026-03-01', resultadoCentavos: 10007 }), // R$ 100,07
      operacao({ data: '2026-03-02', resultadoCentavos: -3001 }), // -R$ 30,01
      operacao({ data: '2026-03-03', resultadoCentavos: 1 }) // R$ 0,01
    ]
    const agregado = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    expect(agregado.resultadoLiquidoCentavos).toBe(10007 - 3001 + 1)
    expect(agregado.quantidadeTotalOperacoes).toBe(3)
  })

  it('ganhosRealizados soma só resultados > 0; perdasRealizadas é MAGNITUDE (sempre >= 0) dos resultados < 0', () => {
    const operacoes = [
      operacao({ data: '2026-03-01', resultadoCentavos: 500 }),
      operacao({ data: '2026-03-02', resultadoCentavos: 300 }),
      operacao({ data: '2026-03-03', resultadoCentavos: -700 }),
      operacao({ data: '2026-03-04', resultadoCentavos: -100 })
    ]
    const agregado = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    expect(agregado.ganhosRealizadosCentavos).toBe(800)
    expect(agregado.perdasRealizadasCentavos).toBe(800) // magnitude positiva, nunca -800
    expect(agregado.perdasRealizadasCentavos).toBeGreaterThanOrEqual(0)
    // Contrato de sinal: resultadoLiquido = ganhos - perdas (perdas como magnitude), sempre.
    expect(agregado.resultadoLiquidoCentavos).toBe(agregado.ganhosRealizadosCentavos - agregado.perdasRealizadasCentavos)
  })

  it('contagens ganho/perda/zero reconciliam exatamente com o total de operações do período', () => {
    const operacoes = [
      operacao({ data: '2026-03-01', resultadoCentavos: 100 }),
      operacao({ data: '2026-03-02', resultadoCentavos: -50 }),
      operacao({ data: '2026-03-03', resultadoCentavos: 0 }),
      operacao({ data: '2026-03-04', resultadoCentavos: 0 }),
      operacao({ data: '2026-03-05', resultadoCentavos: 25 })
    ]
    const agregado = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    expect(agregado.quantidadeOperacoesGanho).toBe(2)
    expect(agregado.quantidadeOperacoesPerda).toBe(1)
    expect(agregado.quantidadeOperacoesZero).toBe(2)
    expect(agregado.quantidadeOperacoesGanho + agregado.quantidadeOperacoesPerda + agregado.quantidadeOperacoesZero).toBe(
      agregado.quantidadeTotalOperacoes
    )
  })

  it('operação negativa permanece negativa na lista de drill-down (nunca normalizada/positivada)', () => {
    const operacoes = [operacao({ data: '2026-03-01', resultadoCentavos: -4250 })]
    const agregado = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    expect(agregado.operacoes[0]!.resultadoCentavos).toBe(-4250)
  })

  it('mês sem operações: agregado zerado é uma afirmação legítima (não confundir com ausência de vigente, que é responsabilidade da camada de aplicação)', () => {
    const operacoes = [operacao({ data: '2026-03-01', resultadoCentavos: 100 })]
    const agregado = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 6 })
    expect(agregado.quantidadeTotalOperacoes).toBe(0)
    expect(agregado.resultadoLiquidoCentavos).toBe(0)
    expect(agregado.ganhosRealizadosCentavos).toBe(0)
    expect(agregado.perdasRealizadasCentavos).toBe(0)
  })

  it('derivarPeriodosDisponiveis: só meses com evidência real, nunca fabrica mês intermediário sem operação', () => {
    const operacoes = [
      operacao({ data: '2026-01-15', resultadoCentavos: 1 }),
      operacao({ data: '2026-03-20', resultadoCentavos: 1 })
      // Fevereiro deliberadamente ausente.
    ]
    const periodos = derivarPeriodosDisponiveis(operacoes)
    expect(periodos).toEqual([
      { ano: 2026, mes: 1 },
      { ano: 2026, mes: 3 }
    ])
    expect(periodos.some((p) => p.mes === 2)).toBe(false)
  })

  it('derivarPeriodosDisponiveis: ordenado cronologicamente e sem duplicatas, mesmo com múltiplas operações no mesmo mês', () => {
    const operacoes = [
      operacao({ data: '2026-04-01', resultadoCentavos: 1 }),
      operacao({ data: '2022-08-09', resultadoCentavos: 1 }),
      operacao({ data: '2022-08-31', resultadoCentavos: 1 }),
      operacao({ data: '2026-01-01', resultadoCentavos: 1 })
    ]
    const periodos = derivarPeriodosDisponiveis(operacoes)
    expect(periodos).toEqual([
      { ano: 2022, mes: 8 },
      { ano: 2026, mes: 1 },
      { ano: 2026, mes: 4 }
    ])
  })

  it('determinismo: mesma entrada produz exatamente o mesmo agregado em chamadas repetidas', () => {
    const operacoes = [
      operacao({ data: '2026-03-01', resultadoCentavos: 777 }),
      operacao({ data: '2026-03-02', resultadoCentavos: -333 })
    ]
    const a = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    const b = calcularResultadoRealizadoMensal(operacoes, { ano: 2026, mes: 3 })
    expect(a).toEqual(b)
  })

  it('agruparResultadoRealizadoPorTipo: agrupa pelo texto de Tipo observado, verbatim — nunca mapeia para taxonomia patrimonial', () => {
    const operacoes = [
      operacao({ data: '2026-03-01', resultadoCentavos: 100, tipo: 'Opções' }),
      operacao({ data: '2026-03-02', resultadoCentavos: -50, tipo: 'Opções' }),
      operacao({ data: '2026-03-03', resultadoCentavos: 200, tipo: 'Ações' })
    ]
    const distribuicao = agruparResultadoRealizadoPorTipo(operacoes)
    const opcoes = distribuicao.find((d) => d.tipo === 'Opções')
    const acoes = distribuicao.find((d) => d.tipo === 'Ações')
    expect(opcoes).toEqual({ tipo: 'Opções', quantidadeOperacoes: 2, resultadoLiquidoCentavos: 50 })
    expect(acoes).toEqual({ tipo: 'Ações', quantidadeOperacoes: 1, resultadoLiquidoCentavos: 200 })
  })
})
