import { describe, expect, it } from 'vitest'
import { resumirFluxoFinanceiro, resumirSalarioIdentificado, type ItemSalarioIdentificado } from '../../../app/domain/fluxo-financeiro.js'

const salario = (centavos: number, extra: Partial<ItemSalarioIdentificado> = {}): ItemSalarioIdentificado => ({
  origemTipo: 'lancamento-santander',
  centavos,
  tipoEconomico: null,
  categoria: 'Receitas',
  subcategoria: 'Salário',
  ...extra
})

const ZERO = { quantidade: 0, centavos: 0, demaisEntradasQuantidade: 0, demaisEntradasCentavos: 0 }

describe('resumirSalarioIdentificado — subtotal parcial dentro das Entradas', () => {
  it('dois créditos distintos no mesmo dia contam separadamente (nunca unidos)', () => {
    expect(resumirSalarioIdentificado([salario(1000000), salario(300000)])).toEqual({
      quantidade: 2,
      centavos: 1300000,
      demaisEntradasQuantidade: 0,
      demaisEntradasCentavos: 0
    })
  })

  it('dois créditos IDÊNTICOS (mesma data/valor) também contam duas vezes — sem dedupe por coincidência', () => {
    expect(resumirSalarioIdentificado([salario(500), salario(500)]).quantidade).toBe(2)
  })

  it('demais entradas = Entradas do contrato menos Salário; sem classificação ou outra categoria ficam ali', () => {
    const r = resumirSalarioIdentificado([
      salario(1000),
      salario(200, { categoria: null, subcategoria: null }),
      salario(300, { subcategoria: 'Aluguel' }),
      salario(400, { subcategoria: null })
    ])
    expect(r).toEqual({ quantidade: 1, centavos: 1000, demaisEntradasQuantidade: 3, demaisEntradasCentavos: 900 })
  })

  it.each(['TransferenciaInterna', 'PagamentoFatura', 'AporteInvestimento', 'ResgateInvestimento'] as const)(
    'Tipo Econômico explícito %s exclui o crédito do subtotal e das demais entradas',
    (tipoEconomico) => {
      expect(resumirSalarioIdentificado([salario(1000, { tipoEconomico })])).toEqual(ZERO)
    }
  )

  it('estorno é Entrada, mas nunca salário, mesmo com categoria Salário', () => {
    expect(resumirSalarioIdentificado([salario(1000, { tipoEconomico: 'Estorno' })])).toEqual({ ...ZERO, demaisEntradasQuantidade: 1, demaisEntradasCentavos: 1000 })
  })

  it("Tipo Econômico 'Receita' explícito continua contando como Salário quando a categoria é Salário", () => {
    expect(resumirSalarioIdentificado([salario(1000, { tipoEconomico: 'Receita' })]).quantidade).toBe(1)
  })

  it('valor negativo e origem de fatura nunca são Salário identificado', () => {
    expect(resumirSalarioIdentificado([salario(-1000)]).quantidade).toBe(0)
    expect(resumirSalarioIdentificado([salario(1000, { origemTipo: 'lancamento-fatura-c6' })]).quantidade).toBe(0)
    expect(resumirSalarioIdentificado([salario(-1000, { origemTipo: 'lancamento-fatura-c6', tipoEconomico: 'Receita' })]).quantidade).toBe(0)
  })

  it('sem itens: zeros, sem inventar salário', () => {
    expect(resumirSalarioIdentificado([])).toEqual(ZERO)
  })

  it('salário + demais entradas == Entradas do contrato canônico, e nenhuma parcela é negativa (soma direta, nunca subtração)', () => {
    const itens: ItemSalarioIdentificado[] = [
      salario(1000),
      salario(250, { categoria: null, subcategoria: null }),
      salario(-70, { categoria: null, subcategoria: null }),
      salario(900, { tipoEconomico: 'TransferenciaInterna' }),
      salario(300, { origemTipo: 'lancamento-fatura-c6', categoria: null, subcategoria: null }),
      salario(-40, { origemTipo: 'lancamento-fatura-c6', tipoEconomico: 'Receita' }),
      salario(60, { tipoEconomico: 'Receita', categoria: 'Outras', subcategoria: 'Diversos' })
    ]
    const r = resumirSalarioIdentificado(itens)
    const entradas = resumirFluxoFinanceiro(itens)
    expect(r.quantidade + r.demaisEntradasQuantidade).toBe(entradas.entradasQuantidade)
    expect(r.centavos + r.demaisEntradasCentavos).toBe(entradas.entradasCentavos)
    for (const v of [r.quantidade, r.centavos, r.demaisEntradasQuantidade, r.demaisEntradasCentavos]) expect(v).toBeGreaterThanOrEqual(0)
  })
})
