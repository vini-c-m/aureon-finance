import { describe, expect, it } from 'vitest'
import { destinoNaDistribuicao, determinarFluxoFinanceiro, resumirFluxoFinanceiro, resumirSalarioIdentificado, PAR_SALARIO_PADRAO } from '../../../app/domain/fluxo-financeiro.js'

describe('fluxo-financeiro — determinarFluxoFinanceiro (fecha #26/#27)', () => {
  it('extrato (Banco A/Santander/C6): sinal cru continua a fonte de verdade — negativo é saída, positivo é entrada', () => {
    expect(determinarFluxoFinanceiro('lancamento-banco-a', -5000, null)).toEqual({ tipo: 'saida' })
    expect(determinarFluxoFinanceiro('lancamento-banco-a', 5000, null)).toEqual({ tipo: 'entrada' })
    expect(determinarFluxoFinanceiro('lancamento-santander', -100, null)).toEqual({ tipo: 'saida' })
    expect(determinarFluxoFinanceiro('lancamento-santander', 100, null)).toEqual({ tipo: 'entrada' })
    expect(determinarFluxoFinanceiro('lancamento-c6', -1, null)).toEqual({ tipo: 'saida' })
    expect(determinarFluxoFinanceiro('lancamento-c6', 1, null)).toEqual({ tipo: 'entrada' })
  })

  it('fatura C6: compra confirmada (positivo) é Saída — evidência real', () => {
    expect(determinarFluxoFinanceiro('lancamento-fatura-c6', 10050, null)).toEqual({ tipo: 'saida' })
  })

  it('fatura Itaú: compra confirmada (positivo) é Saída — evidência estrutural, seção "Lançamentos: compras e saques"', () => {
    expect(determinarFluxoFinanceiro('lancamento-fatura-itau', 2000, null)).toEqual({ tipo: 'saida' })
  })

  it('crédito/estorno de fatura (negativo, sem Tipo Econômico): nunca vira Entrada — ambíguo, sem contrato explícito para C6 nem Itaú', () => {
    expect(determinarFluxoFinanceiro('lancamento-fatura-c6', -557194, null)).toEqual({
      tipo: 'ambiguo',
      motivo: 'credito-fatura-sem-contrato'
    })
    expect(determinarFluxoFinanceiro('lancamento-fatura-itau', -100, null)).toEqual({
      tipo: 'ambiguo',
      motivo: 'credito-fatura-sem-contrato'
    })
  })

  it('PagamentoFatura: excluído independente de origem/sinal — mesma saída de caixa das compras individuais', () => {
    expect(determinarFluxoFinanceiro('lancamento-c6', -1091835, 'PagamentoFatura')).toEqual({
      tipo: 'excluido',
      motivo: 'PagamentoFatura'
    })
  })

  it('TransferenciaInterna: excluída dos dois lados, seja qual for o sinal', () => {
    expect(determinarFluxoFinanceiro('lancamento-c6', -5000, 'TransferenciaInterna')).toEqual({
      tipo: 'excluido',
      motivo: 'TransferenciaInterna'
    })
    expect(determinarFluxoFinanceiro('lancamento-c6', 5000, 'TransferenciaInterna')).toEqual({
      tipo: 'excluido',
      motivo: 'TransferenciaInterna'
    })
  })

  describe('Estorno: compra é Saída, estorno é Entrada', () => {
    const SUB = 'Restituições, Estornos e Devoluções'

    it.each([
      ['lancamento-c6', 9800],
      ['lancamento-santander', 9800],
      ['lancamento-fatura-c6', -9800],
      ['lancamento-fatura-itau', -9800],
      ['lancamento-fatura-santander', -9800]
    ] as const)('%s: o crédito identificado como estorno é Entrada marcada, sem compra original', (origem, centavos) => {
      expect(determinarFluxoFinanceiro(origem, centavos, 'Estorno')).toEqual({ tipo: 'entrada', estorno: true })
    })

    it('o débito com a mesma natureza (envio devolvido, estorno desfeito) é Saída: nada é anulado', () => {
      expect(determinarFluxoFinanceiro('lancamento-santander', -2000, 'Estorno')).toEqual({ tipo: 'saida' })
      expect(determinarFluxoFinanceiro('lancamento-fatura-c6', 2000, 'Estorno')).toEqual({ tipo: 'saida' })
    })

    it('classificação pela subcategoria de estornos identifica o crédito de fatura; sem identificação segue ambíguo; pagamento de fatura segue excluído', () => {
      expect(determinarFluxoFinanceiro('lancamento-fatura-itau', -500, null, SUB)).toEqual({ tipo: 'entrada', estorno: true })
      expect(determinarFluxoFinanceiro('lancamento-fatura-itau', -500, null, 'Supermercado')).toEqual({ tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' })
      expect(determinarFluxoFinanceiro('lancamento-fatura-itau', -500, null)).toEqual({ tipo: 'ambiguo', motivo: 'credito-fatura-sem-contrato' })
      expect(determinarFluxoFinanceiro('lancamento-fatura-itau', -500, 'PagamentoFatura', SUB)).toEqual({ tipo: 'excluido', motivo: 'PagamentoFatura' })
    })

    it('integral e parcial, no mesmo mês e sem compra: Saída pela compra, Entrada pelo valor estornado, uma única vez; nunca salário', () => {
      const compra = { origemTipo: 'lancamento-fatura-c6', centavos: 10000, tipoEconomico: null }
      const integral = { origemTipo: 'lancamento-fatura-c6', centavos: -10000, tipoEconomico: 'Estorno' as const }
      const parcial = { ...integral, centavos: -3000 }
      for (const e of [integral, parcial]) {
        const r = resumirFluxoFinanceiro([compra, e])
        const valor = -e.centavos
        expect(r).toMatchObject({ saidasQuantidade: 1, saidasCentavos: 10000, entradasQuantidade: 1, entradasCentavos: valor, resultadoCentavos: valor - 10000, excluidos: {}, ambiguos: { quantidade: 0, centavos: 0 } })
        expect(r.estornos).toEqual({ quantidade: 1, centavos: valor })
        expect(resumirSalarioIdentificado([compra, e].map((x) => ({ ...x, categoria: null, subcategoria: null })), PAR_SALARIO_PADRAO)).toMatchObject({ quantidade: 0, centavos: 0 })
      }
      expect(resumirFluxoFinanceiro([integral])).toMatchObject({ entradasCentavos: 10000, saidasCentavos: 0, resultadoCentavos: 10000 })
    })
  })

  it('Aporte/Resgate classificados manualmente: excluídos (conceito patrimonial, nunca Resultado Financeiro)', () => {
    expect(determinarFluxoFinanceiro('lancamento-banco-a', -100000, 'AporteInvestimento')).toEqual({
      tipo: 'excluido',
      motivo: 'AporteInvestimento'
    })
    expect(determinarFluxoFinanceiro('lancamento-banco-a', 100000, 'ResgateInvestimento')).toEqual({
      tipo: 'excluido',
      motivo: 'ResgateInvestimento'
    })
  })

  it('Despesa/Receita classificados manualmente: decisão humana explícita sempre prevalece sobre a ambiguidade estrutural', () => {
    expect(determinarFluxoFinanceiro('lancamento-fatura-c6', -557194, 'Despesa')).toEqual({ tipo: 'saida' })
    expect(determinarFluxoFinanceiro('lancamento-fatura-c6', -557194, 'Receita')).toEqual({ tipo: 'entrada' })
  })

  it('origem não reconhecida: nunca lança, nunca força direção — ambíguo defensivo', () => {
    expect(determinarFluxoFinanceiro('posicao-btg', 100, null)).toEqual({ tipo: 'ambiguo', motivo: 'origem-nao-reconhecida' })
  })
})

describe('fluxo-financeiro — resumirFluxoFinanceiro (agregação pura, reusável por Home/Financeiro)', () => {
  it('separa entradas/saídas/excluídos/ambíguos e calcula resultado só com o que foi classificado', () => {
    const resumo = resumirFluxoFinanceiro([
      { origemTipo: 'lancamento-banco-a', centavos: 100000, tipoEconomico: null }, // entrada
      { origemTipo: 'lancamento-banco-a', centavos: -30000, tipoEconomico: null }, // saída
      { origemTipo: 'lancamento-fatura-c6', centavos: 5000, tipoEconomico: null }, // saída (compra)
      { origemTipo: 'lancamento-fatura-c6', centavos: -2000, tipoEconomico: null }, // ambíguo
      { origemTipo: 'lancamento-c6', centavos: -1000, tipoEconomico: 'PagamentoFatura' }, // excluído
      { origemTipo: 'lancamento-c6', centavos: 4000, tipoEconomico: 'TransferenciaInterna' } // excluído
    ])

    expect(resumo.entradasQuantidade).toBe(1)
    expect(resumo.entradasCentavos).toBe(100000)
    expect(resumo.saidasQuantidade).toBe(2)
    expect(resumo.saidasCentavos).toBe(35000)
    expect(resumo.resultadoCentavos).toBe(65000)
    expect(resumo.ambiguos).toEqual({ quantidade: 1, centavos: 2000 })
    expect(resumo.excluidos).toEqual({
      PagamentoFatura: { quantidade: 1, centavos: 1000 },
      TransferenciaInterna: { quantidade: 1, centavos: 4000 }
    })
  })

  it('lista vazia: resumo zerado, nenhuma divisão por zero', () => {
    expect(resumirFluxoFinanceiro([])).toEqual({
      entradasQuantidade: 0,
      entradasCentavos: 0,
      saidasQuantidade: 0,
      saidasCentavos: 0,
      resultadoCentavos: 0,
      estornos: { quantidade: 0, centavos: 0 },
      excluidos: {},
      ambiguos: { quantidade: 0, centavos: 0 },
      brutoExtrato: { creditosQuantidade: 0, creditosCentavos: 0, debitosQuantidade: 0, debitosCentavos: 0 }
    })
  })

  // O fluxo bancário BRUTO é a soma de TODOS os créditos/débitos dos extratos, antes de qualquer exclusão — nunca de fatura de cartão.
  it('Fluxo bancário bruto soma créditos e débitos de extrato mesmo quando o contrato os exclui; fatura de cartão não entra', () => {
    const r = resumirFluxoFinanceiro([
      { origemTipo: 'lancamento-santander', centavos: 100000, tipoEconomico: null }, // receita comum
      { origemTipo: 'lancamento-santander', centavos: 5000000, tipoEconomico: 'ResgateInvestimento' }, // resgate: fora de Entradas, dentro do bruto
      { origemTipo: 'lancamento-santander', centavos: -300000, tipoEconomico: 'TransferenciaInterna' }, // transferência própria
      { origemTipo: 'lancamento-c6', centavos: -2000, tipoEconomico: null },
      { origemTipo: 'lancamento-fatura-c6', centavos: 7000, tipoEconomico: null } // compra de cartão: não é movimento de conta
    ])
    expect(r.entradasCentavos).toBe(100000)
    expect(r.saidasCentavos).toBe(2000 + 7000)
    expect(r.brutoExtrato).toEqual({ creditosQuantidade: 2, creditosCentavos: 5100000, debitosQuantidade: 2, debitosCentavos: 302000 })
  })
})

describe('fluxo-financeiro — destinoNaDistribuicao (Despesas por categoria × Outras movimentações)', () => {
  const fluxo = (origem: string, centavos: number, tipo: Parameters<typeof determinarFluxoFinanceiro>[2]) => determinarFluxoFinanceiro(origem, centavos, tipo)

  it('Despesa explícita com categoria vai para "por categoria" (é Saída pelo contrato)', () => {
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', -5000, 'Despesa'), 'Despesa', 'Alimentação')).toEqual({ grupo: 'categoria', categoria: 'Alimentação' })
  })

  it('Despesa explícita em compra de fatura (valor positivo) também vai para "por categoria"', () => {
    expect(destinoNaDistribuicao(fluxo('lancamento-fatura-c6', 5000, 'Despesa'), 'Despesa', 'Lazer')).toEqual({ grupo: 'categoria', categoria: 'Lazer' })
  })

  it('Despesa explícita sem categoria: nenhum grupo (não inventa categoria; segue Saída)', () => {
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', -5000, 'Despesa'), 'Despesa', null)).toEqual({ grupo: 'nenhum' })
  })

  it('Receita explícita (Entrada) nunca é despesa por categoria nem "outra movimentação"', () => {
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', 120000, 'Receita'), 'Receita', 'Receitas')).toEqual({ grupo: 'nenhum' })
  })

  it('Receita explícita com valor negativo continua Entrada — nunca vira despesa só pelo sinal', () => {
    expect(fluxo('lancamento-banco-a', -100, 'Receita')).toEqual({ tipo: 'entrada' })
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', -100, 'Receita'), 'Receita', 'Receitas')).toEqual({ grupo: 'nenhum' })
  })

  it.each(['PagamentoFatura', 'TransferenciaInterna', 'AporteInvestimento', 'ResgateInvestimento'] as const)('%s (excluído) vai para "outras", mesmo com categoria', (tipo) => {
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', -5000, tipo), tipo, 'Pagamento de Cartões')).toEqual({ grupo: 'outras', tipoEconomico: tipo })
  })

  it('sem Tipo: Saída com categoria vai para "por categoria"; Entrada com categoria e crédito ambíguo de fatura ficam fora', () => {
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', -5000, null), null, 'Lazer')).toEqual({ grupo: 'categoria', categoria: 'Lazer' })
    expect(destinoNaDistribuicao(fluxo('lancamento-banco-a', 5000, null), null, 'Pagamento de Cartões')).toEqual({ grupo: 'nenhum' })
    expect(destinoNaDistribuicao(fluxo('lancamento-fatura-c6', -5000, null), null, 'Lazer')).toEqual({ grupo: 'nenhum' })
  })
})
