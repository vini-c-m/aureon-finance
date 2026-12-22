import { describe, expect, it } from 'vitest'
import { concentracaoTopN, mudancasDeParticipacao, numeroDelta, numeroMoeda, numeroPct, percentualInteiro, textoDelta, variacaoPercentualCategoria } from './calculos'
import { evolucaoAtivos, ponto } from './insights-fixture'

describe('calculos de Aureon Insights — centavos exatos, sem regra financeira nova', () => {
  it('percentual inteiro por centavos, arredondado como o backend; sem base positiva não divide', () => {
    expect(percentualInteiro(425000, 1000000)).toBe(43)
    expect(percentualInteiro(1, 3)).toBe(33)
    expect(percentualInteiro(10, 0)).toBeNull()
    expect(percentualInteiro(10, -5)).toBeNull()
  })

  it('concentração das N maiores: soma exata em centavos sobre o total categorizado', () => {
    const cats = [
      { categoria: 'A', quantidade: 1, valor: '100.10' },
      { categoria: 'B', quantidade: 1, valor: '50.05' },
      { categoria: 'C', quantidade: 1, valor: '25.00' },
      { categoria: 'D', quantidade: 1, valor: '24.85' }
    ]
    expect(concentracaoTopN(cats, 3)).toEqual({ percentual: 88, nomes: ['A', 'B', 'C'] }) // 175,15 / 200,00
    expect(concentracaoTopN(cats.slice(0, 2), 3)).toBeNull() // menos de 3 categorias: nunca "as 3 maiores"
  })

  it('variação percentual da categoria: base zero não vira infinito', () => {
    expect(variacaoPercentualCategoria({ atual: '2817.40', anterior: '2405.00' })).toBe(17)
    expect(variacaoPercentualCategoria({ atual: '470.00', anterior: '840.00' })).toBe(-44)
    expect(variacaoPercentualCategoria({ atual: '100.00', anterior: '0.00' })).toBeNull()
  })

  it('delta tem sinal explícito e nunca é rotulado; moeda e máscara', () => {
    expect(textoDelta('1177.77')).toBe('+ R$ 1.177,77')
    expect(textoDelta('-1177.77')).toBe('- R$ 1.177,77')
    expect(textoDelta('0.00')).toBe('R$ 0,00')
    const oculto = numeroDelta('1177.77', () => '••••••')
    expect(oculto.texto).toBe('••••••')
    expect(oculto.mascarado).toBe(true)
    expect(numeroMoeda('10.00', (t) => t).mascarado).toBe(false)
  })

  it('só percentual inteiro anima (com casas a trajetória arredondaria para outro número)', () => {
    expect(numeroPct(42).valor).toBe(42)
    expect(numeroPct(45.9, 1).valor).toBeUndefined()
    expect(numeroPct(45.9, 1).texto).toBe('45,9%')
  })

  describe('mudança de participação por classe (mesma fonte, dois meses)', () => {
    const set = ponto(2026, 9, '1000.00', [['Renda Fixa', '500.00'], ['Ações', '300.00'], [null, '200.00']], { valor: '10.00', percentual: 1 })
    const out = ponto(2026, 10, '1100.00', [['Renda Fixa', '500.00'], ['Ações', '440.00'], [null, '160.00']], { valor: '100.00', percentual: 10 })

    it('calcula pontos percentuais exatos e ordena pela maior mudança', () => {
      const r = mudancasDeParticipacao(evolucaoAtivos([set, out]), 'Ativos', { ano: 2026, mes: 10 })!
      // Ações 30% → 40%; Sem classe 20% → 14,5%; Renda Fixa 50% → 45,5% (centavos exatos sobre o total de cada mês)
      expect(r.map((m) => [m.categoria, m.pontos])).toEqual([
        ['Ações', 10],
        ['Sem classificação identificada', -5.5],
        ['Renda Fixa', -4.5]
      ])
    })

    it('sem mês anterior, mês ambíguo ou sem variação (cobertura diferente): nada (nunca compara o que o backend não provou)', () => {
      expect(mudancasDeParticipacao(evolucaoAtivos([out]), 'Ativos', { ano: 2026, mes: 10 })).toBeNull()
      const semVar = ponto(2026, 10, '1100.00', [['Renda Fixa', '1100.00']], null)
      expect(mudancasDeParticipacao(evolucaoAtivos([set, semVar]), 'Ativos', { ano: 2026, mes: 10 })).toBeNull()
      const ambiguo = ponto(2026, 9, null, [['Renda Fixa', '1000.00']])
      expect(mudancasDeParticipacao(evolucaoAtivos([ambiguo, out]), 'Ativos', { ano: 2026, mes: 10 })).toBeNull()
    })
  })
})
