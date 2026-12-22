import { describe, expect, it } from 'vitest'
import { calcularNaturezasProvadas, VERSAO_REGRA_NATUREZA_PROVADA, type LinhaParaNatureza } from '../../../app/domain/prova-natureza-lancamento.js'

/**
 * Crédito da fatura Santander só é Estorno quando a PRÓPRIA fatura prova: mesma fatura, mesma data da compra ("dd/mm" impresso), mesmo estabelecimento e par ÚNICO
 * nos dois sentidos, com o crédito não maior que a compra. Mesma regra do Itaú, estendida ao Santander. Nomes e valores inventados.
 */
let id = 0
const linha = (documentoId: string, data: string, texto: string, centavos: number): LinhaParaNatureza => ({ entidadeId: ++id, documentoId, origemTipo: 'lancamento-fatura-santander', data, centavos, texto })
const estornos = (ls: LinhaParaNatureza[]) => calcularNaturezasProvadas(ls).filter((n) => n.regra === 'estorno-compra-mesma-fatura-santander')

describe('estorno-compra-mesma-fatura-santander', () => {
  it('a versão da regra sobe (3) para a reavaliação reconhecer a regra nova', () => {
    expect(VERSAO_REGRA_NATUREZA_PROVADA).toBe(3)
  })

  it('ajuste de centavos na parcela: crédito pequeno com a compra do mesmo dia e loja vira Estorno; a compra fica como está', () => {
    const compra = linha('docA', '17/12', 'LOJA TESTE', 19785)
    const credito = linha('docA', '17/12', 'LOJA TESTE', -2)
    expect(estornos([compra, credito])).toEqual([{ entidadeId: credito.entidadeId, natureza: 'Estorno', regra: 'estorno-compra-mesma-fatura-santander', parEntidadeId: compra.entidadeId }])
  })

  it('sem prova: data diferente, outra fatura, outro estabelecimento ou crédito maior que a compra', () => {
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '11/12', 'LOJA TESTE', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docB', '10/12', 'LOJA TESTE', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'OUTRA LOJA', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', -5001)])).toEqual([])
  })

  it('ambíguo: duas compras candidatas (ou dois créditos) não provam nada', () => {
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', 7000), linha('docA', '10/12', 'LOJA TESTE', -4)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', -4), linha('docA', '10/12', 'LOJA TESTE', -6)])).toEqual([])
  })

  it('a mesma compra parcelada em OUTRA fatura não funde com a desta nem desfaz o par', () => {
    const docA = [linha('docA', '27/12', 'MERCADO TESTE', 32785), linha('docA', '27/12', 'MERCADO TESTE', -4)]
    const docB = [linha('docB', '27/12', 'MERCADO TESTE', 32785)]
    expect(estornos([...docA, ...docB]).map((n) => n.entidadeId)).toEqual([docA[1]!.entidadeId])
  })

  it('não cruza emissores: crédito Santander nunca pareia com compra Itaú (e vice-versa)', () => {
    const compraItau: LinhaParaNatureza = { entidadeId: ++id, documentoId: 'docA', origemTipo: 'lancamento-fatura-itau', data: '10/12', centavos: 5000, texto: 'LOJA TESTE' }
    expect(estornos([compraItau, linha('docA', '10/12', 'LOJA TESTE', -4)])).toEqual([])
  })
})
