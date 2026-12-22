import { describe, expect, it } from 'vitest'
import { VALIDADORES_ENTIDADE } from '../../../app/persistence/validadores-entidade'
import { VALIDADORES_PROPOSTA } from '../../../app/persistence/validadores-payload'
import { NATUREZAS_PROPOSTA_SANTANDER } from '../../../app/domain/revisao-fatura-santander'

/**
 * Regressão: o crédito da fatura Santander passou a ser proposto e promovido. Se só o validador da PROPOSTA o aceitasse, a leitura da entidade definitiva
 * (fail-closed) recusaria o payload e TODA consulta de movimentações falharia (visto no app real: 0 movimentações, revisão em lote em erro). Os dois lados usam a mesma lista.
 */
const proposta = { natureza: 'credito-nao-classificado', titularObservado: 'TITULAR TESTE', cartaoObservado: '0000', produtoObservado: null, dataOriginal: '17/12', descricao: 'LOJA TESTE', parcela: null, valorReais: -0.02, valorDolares: null, internacional: false }
const entidade = { natureza: 'credito-nao-classificado', titularObservado: 'TITULAR TESTE', cartaoObservado: '0000', produtoObservado: null, dataOriginal: '17/12', descricao: 'LOJA TESTE', parcela: null, valorDolares: null, internacional: false }

describe('crédito da fatura Santander — proposta e entidade aceitas pelas MESMAS naturezas', () => {
  it('a proposta e a entidade definitiva do crédito são válidas', () => {
    expect(VALIDADORES_PROPOSTA['lancamento-fatura-santander']!(proposta)).toBe(true)
    expect(VALIDADORES_ENTIDADE['lancamento-fatura-santander']!(entidade)).toBe(true)
  })
  it('toda natureza proposta é legível como entidade; pagamento continua fora dos dois', () => {
    for (const natureza of NATUREZAS_PROPOSTA_SANTANDER) {
      expect(VALIDADORES_PROPOSTA['lancamento-fatura-santander']!({ ...proposta, natureza }), natureza).toBe(true)
      expect(VALIDADORES_ENTIDADE['lancamento-fatura-santander']!({ ...entidade, natureza }), natureza).toBe(true)
    }
    expect(VALIDADORES_PROPOSTA['lancamento-fatura-santander']!({ ...proposta, natureza: 'pagamento' })).toBe(false)
    expect(VALIDADORES_ENTIDADE['lancamento-fatura-santander']!({ ...entidade, natureza: 'pagamento' })).toBe(false)
  })
})
