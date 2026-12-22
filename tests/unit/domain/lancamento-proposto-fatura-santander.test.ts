import { describe, expect, it } from 'vitest'
import { paraLancamentoPropostoFaturaSantander, valorPropostoSantander } from '../../../app/domain/lancamento-proposto-fatura-santander'
import { ehNaturezaProposta } from '../../../app/domain/revisao-fatura-santander'
import type { RegistroExtraidoFaturaSantander } from '../../../app/domain/registro-extraido'

// Dados inventados (nenhum nome, cartão ou valor real).
function registro(sobre: Partial<RegistroExtraidoFaturaSantander>): RegistroExtraidoFaturaSantander {
  return {
    documentoFisicoId: 'doc-x',
    natureza: 'compra',
    titularObservado: 'TITULAR TESTE',
    cartaoObservado: '0000',
    produtoObservado: 'PRODUTO TESTE',
    dataOriginal: '10/01',
    descricaoOriginal: 'LOJA TESTE',
    parcela: null,
    valorReais: 12.34,
    valorDolares: null,
    internacional: false,
    ...sobre
  } as RegistroExtraidoFaturaSantander
}

describe('Crédito da fatura Santander vira lançamento proposto (como no Itaú e no C6)', () => {
  it('o crédito é proposto com a natureza do documento e valor NEGATIVO, qualquer que seja o sinal lido', () => {
    for (const lido of [0.05, -0.05]) {
      const p = paraLancamentoPropostoFaturaSantander(registro({ natureza: 'credito-nao-classificado', valorReais: lido }))
      expect(p).not.toBeNull()
      expect(p!.natureza).toBe('credito-nao-classificado')
      expect(p!.valorReais).toBe(-0.05)
    }
  })

  it('o pagamento da fatura continua FORA das propostas (já é preservado fora das despesas)', () => {
    expect(paraLancamentoPropostoFaturaSantander(registro({ natureza: 'pagamento', valorReais: -100 }))).toBeNull()
    expect(ehNaturezaProposta('pagamento')).toBe(false)
  })

  it('compra, saque, encargo e tarifa não mudam de sinal', () => {
    for (const natureza of ['compra', 'saque', 'encargo', 'tarifa'] as const) {
      expect(valorPropostoSantander(natureza, 12.34)).toBe(12.34)
      expect(paraLancamentoPropostoFaturaSantander(registro({ natureza, valorReais: 12.34 }))!.valorReais).toBe(12.34)
    }
  })

  it('a revisão manual da fatura usa a mesma regra: crédito é natureza proposta', () => {
    expect(ehNaturezaProposta('credito-nao-classificado')).toBe(true)
  })
})
