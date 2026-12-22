import { describe, expect, it } from 'vitest'
import { comparacaoPorCategoria, gastosPorEstabelecimentoDoConsumo, maiorDespesaDoConsumo, subcategoriasDoConsumo } from '../../../app/application/financeiro-mensal'
import type { AgregadoTransacao } from '../../../app/persistence/repositorio-consulta'

/** "Onde mais gastei" usa EXATAMENTE o consumo de "Despesas por categoria" — nada de transferência, pagamento de fatura, aporte nem entrada. */
const a = (p: Partial<AgregadoTransacao>): AgregadoTransacao => ({
  valorPrincipalCentavos: 1000,
  direcaoObservada: 'saida',
  origemTipo: 'lancamento-fatura-c6',
  categoria: 'Mercado',
  subcategoria: null,
  tipoEconomico: 'Despesa',
  parcelaFatura: null,
  descricao: 'MERCADO A',
  ...p
}) as AgregadoTransacao

describe('gastosPorEstabelecimentoDoConsumo', () => {
  it('agrupa só o consumo categorizado e deixa de fora o que não é consumo', () => {
    const r = gastosPorEstabelecimentoDoConsumo([
      a({ descricao: 'MERCADO A 01/03', valorPrincipalCentavos: 1000 }),
      a({ descricao: 'MERCADO A', valorPrincipalCentavos: 2500 }),
      a({ descricao: 'CINEMA', valorPrincipalCentavos: 4000, categoria: 'Lazer' }),
      a({ descricao: 'PAGAMENTO FATURA', valorPrincipalCentavos: -90000, origemTipo: 'lancamento-c6', tipoEconomico: 'PagamentoFatura', categoria: null }),
      a({ descricao: 'APORTE', valorPrincipalCentavos: -50000, origemTipo: 'lancamento-santander', tipoEconomico: 'AporteInvestimento', categoria: null })
    ])
    expect(r.itens.map((i) => [i.nome, i.quantidade, i.valor])).toEqual([
      ['CINEMA', 1, '40.00'],
      ['MERCADO A', 2, '35.00']
    ])
    expect(r.outros).toBeNull()
  })

  it('sem consumo: lista vazia (ausência não vira zero fabricado)', () => {
    expect(gastosPorEstabelecimentoDoConsumo([])).toEqual({ itens: [], outros: null })
  })
})

describe('comparacaoPorCategoria', () => {
  const c = (categoria: string, centavos: number) => ({ categoria, quantidade: 1, centavos })

  it('maiores variações primeiro, com sentido e valor absoluto; categoria só em um mês entra com 0 no outro; igual não aparece', () => {
    const r = comparacaoPorCategoria([c('Mercado', 50000), c('Lazer', 10000), c('Saúde', 7000)], [c('Mercado', 30000), c('Lazer', 10000), c('Transporte', 4000)])
    expect(r).toEqual([
      { categoria: 'Mercado', atual: '500.00', anterior: '300.00', variacao: '200.00', sentido: 'mais' },
      { categoria: 'Saúde', atual: '70.00', anterior: '0.00', variacao: '70.00', sentido: 'mais' },
      { categoria: 'Transporte', atual: '0.00', anterior: '40.00', variacao: '40.00', sentido: 'menos' }
    ])
  })

  it('limita a 8 categorias', () => {
    const atual = Array.from({ length: 12 }, (_, i) => c(`C${i}`, (i + 1) * 100))
    expect(comparacaoPorCategoria(atual, [])).toHaveLength(8)
  })
})

describe('maiorDespesaDoConsumo (Aureon Insights)', () => {
  it('é a maior despesa individual do MESMO consumo: fatura, aporte, transferência e entrada nunca entram, mesmo sendo maiores', () => {
    const r = maiorDespesaDoConsumo([
      a({ descricao: 'MERCADO A', valorPrincipalCentavos: 2500 }),
      a({ descricao: 'ALUGUEL', valorPrincipalCentavos: 420000, categoria: 'Moradia' }),
      a({ descricao: 'PAGAMENTO FATURA', valorPrincipalCentavos: -9000000, origemTipo: 'lancamento-c6', tipoEconomico: 'PagamentoFatura', categoria: null }),
      a({ descricao: 'APORTE', valorPrincipalCentavos: -5000000, origemTipo: 'lancamento-santander', tipoEconomico: 'AporteInvestimento', categoria: null })
    ])
    expect(r).toEqual({ descricao: 'ALUGUEL', valor: '4200.00' })
  })

  it('empate: a descrição menor (determinístico); sem consumo: null (nunca um valor fabricado)', () => {
    const r = maiorDespesaDoConsumo([a({ descricao: 'B', valorPrincipalCentavos: 1000 }), a({ descricao: 'A', valorPrincipalCentavos: 1000 })])
    expect(r?.descricao).toBe('A')
    expect(maiorDespesaDoConsumo([])).toBeNull()
  })
})

describe('subcategoriasDoConsumo (mapa de concentração, T-2)', () => {
  const centavos = (v: string) => Math.round(Number(v) * 100)
  const base = [
    a({ descricao: 'A', valorPrincipalCentavos: 1000, categoria: 'Alimentação', subcategoria: 'Mercado' }),
    a({ descricao: 'B', valorPrincipalCentavos: 2500, categoria: 'Alimentação', subcategoria: 'Mercado' }),
    a({ descricao: 'C', valorPrincipalCentavos: 700, categoria: 'Alimentação', subcategoria: 'Restaurante' }),
    a({ descricao: 'D', valorPrincipalCentavos: 333, categoria: 'Alimentação', subcategoria: null }),
    a({ descricao: 'E', valorPrincipalCentavos: 9000, categoria: 'Moradia', subcategoria: 'Aluguel' }),
    a({ descricao: 'F', valorPrincipalCentavos: 1, categoria: 'Lazer', subcategoria: null }),
    // nada disto é consumo: nunca entra, mesmo sendo maior
    a({ descricao: 'PAGAMENTO FATURA', valorPrincipalCentavos: -900000, origemTipo: 'lancamento-c6', tipoEconomico: 'PagamentoFatura', categoria: 'Pagamentos', subcategoria: 'Cartão' }),
    a({ descricao: 'APORTE', valorPrincipalCentavos: -500000, origemTipo: 'lancamento-santander', tipoEconomico: 'AporteInvestimento', categoria: 'Investimentos', subcategoria: 'Aporte' }),
    a({ descricao: 'ENTRADA', valorPrincipalCentavos: 800000, origemTipo: 'lancamento-santander', tipoEconomico: 'Receita', categoria: 'Receitas', subcategoria: 'Salário' }),
    a({ descricao: 'PIX SEM FINALIDADE', valorPrincipalCentavos: -77700, origemTipo: 'lancamento-santander', categoria: 'PIX e TED Enviados', subcategoria: null, finalidadeNaoIdentificada: 'sem-finalidade' })
  ]

  it('repartição exata: a soma e a contagem das subcategorias de cada categoria batem com a categoria, em centavos', () => {
    const subs = subcategoriasDoConsumo(base)
    const porCategoria = new Map<string, { centavos: number; quantidade: number }>()
    for (const s of subs) {
      const x = porCategoria.get(s.categoria) ?? { centavos: 0, quantidade: 0 }
      x.centavos += centavos(s.valor)
      x.quantidade += s.quantidade
      porCategoria.set(s.categoria, x)
    }
    // Contas independentes, direto das transações que são consumo (saída com categoria e sem tipo excluído).
    expect(Object.fromEntries(porCategoria)).toEqual({ Alimentação: { centavos: 4533, quantidade: 4 }, Moradia: { centavos: 9000, quantidade: 1 }, Lazer: { centavos: 1, quantidade: 1 } })
    expect(subs.map((s) => s.categoria)).not.toContain('Pagamentos')
    expect(subs.map((s) => s.categoria)).not.toContain('Investimentos')
    expect(subs.map((s) => s.categoria)).not.toContain('Receitas')
    expect(subs.map((s) => s.categoria)).not.toContain('PIX e TED Enviados')
  })

  it('subcategoria ausente continua null (nunca inferida) e fica separada das demais', () => {
    const alim = subcategoriasDoConsumo(base).filter((s) => s.categoria === 'Alimentação')
    expect(alim.map((s) => [s.subcategoria, s.valor, s.quantidade])).toEqual([['Mercado', '35.00', 2], ['Restaurante', '7.00', 1], [null, '3.33', 1]])
  })

  it('é só leitura: não altera a entrada e é idêntica em chamadas repetidas; sem consumo: vazio', () => {
    const copia = JSON.parse(JSON.stringify(base))
    const r1 = subcategoriasDoConsumo(base)
    expect(JSON.parse(JSON.stringify(base))).toEqual(copia)
    expect(subcategoriasDoConsumo(base)).toEqual(r1)
    expect(subcategoriasDoConsumo([])).toEqual([])
  })

  it('o total por categoria acompanha a mesma ordem de "Despesas por categoria" (maior primeiro)', () => {
    expect(subcategoriasDoConsumo(base).map((s) => s.categoria)).toEqual(['Moradia', 'Alimentação', 'Alimentação', 'Alimentação', 'Lazer'])
  })
})
