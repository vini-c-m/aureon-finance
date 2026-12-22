import { describe, expect, it } from 'vitest'
import { categoriaPodeSerAutomaticaEmEntrada, categoriaPodeSerAutomaticaEmSaida } from '../../../app/domain/categoria-entrada.js'

describe('categoriaPodeSerAutomaticaEmEntrada', () => {
  it('só famílias de crédito (receitas, transferência entre contas, investimento), sem depender de acento ou caixa', () => {
    for (const c of ['Receitas', 'receitas', 'Transferências Entre Contas', 'Tranferências Entre Contas', 'Investimento']) expect(categoriaPodeSerAutomaticaEmEntrada(c)).toBe(true)
  })
  it('categoria de despesa num crédito não é automática', () => {
    for (const c of ['Alimentação', 'Despesas Diversas', 'Pagamento de Cartões', 'Despesas das Meninas', 'Saúde']) expect(categoriaPodeSerAutomaticaEmEntrada(c)).toBe(false)
  })
})

describe('categoriaPodeSerAutomaticaEmSaida (E2, simétrico de F15)', () => {
  it('categoria de Receitas nunca é automática numa saída, sem depender de acento ou caixa', () => {
    for (const c of ['Receitas', 'receitas', ' RECEITAS ']) expect(categoriaPodeSerAutomaticaEmSaida(c)).toBe(false)
  })
  it('despesa, transferência, pagamento de cartão e investimento continuam válidos numa saída', () => {
    for (const c of ['Alimentação', 'Despesas Diversas', 'Pagamento de Cartões', 'Tranferências Entre Contas', 'Investimento', 'Despesas Financeiras']) expect(categoriaPodeSerAutomaticaEmSaida(c)).toBe(true)
  })
})
