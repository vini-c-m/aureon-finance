import { describe, expect, it } from 'vitest'
import { calcularNaturezasProvadas, type LinhaParaNatureza } from '../../../app/domain/prova-natureza-lancamento.js'

/**
 * Crédito de fatura Itaú só é Estorno quando a PRÓPRIA fatura prova: mesma fatura, mesma data da compra, mesmo estabelecimento (ignorando a parcela colada) e um par ÚNICO nos dois
 * sentidos, com o crédito não maior que a compra. Qualquer ambiguidade não prova nada. Nomes e valores inventados.
 */
let id = 0
const linha = (documentoId: string, data: string, texto: string, centavos: number): LinhaParaNatureza => ({ entidadeId: ++id, documentoId, origemTipo: 'lancamento-fatura-itau', data, centavos, texto })
const estornos = (ls: LinhaParaNatureza[]) => calcularNaturezasProvadas(ls).filter((n) => n.regra === 'estorno-compra-mesma-fatura-itau')

describe('estorno-compra-mesma-fatura-itau', () => {
  it('ajuste de centavos: crédito pequeno com a compra parcelada do mesmo dia e loja (parcela colada ao nome)', () => {
    const compra = linha('docA', '29/11', 'LOJA TESTE-CT 02/10', 10008)
    const credito = linha('docA', '29/11', 'LOJA TESTE-CT', -81)
    expect(estornos([compra, credito])).toEqual([{ entidadeId: credito.entidadeId, natureza: 'Estorno', regra: 'estorno-compra-mesma-fatura-itau', parEntidadeId: compra.entidadeId }])
  })

  it('parcela colada ao nome SEM espaço na compra ("...IO02/04") casa com o crédito sem parcela ("...IO")', () => {
    const compra = linha('docA', '04/12', 'LOJA DO BAIRRO-CT IO02/04', 9999)
    const credito = linha('docA', '04/12', 'LOJA DO BAIRRO-CT IO', -6)
    expect(estornos([compra, credito]).map((n) => n.entidadeId)).toEqual([credito.entidadeId])
  })

  it('a MESMA compra parcelada que reaparece idêntica na fatura seguinte não funde com a de outro documento nem desfaz o par', () => {
    const docA = [linha('docA', '27/12', 'MERCADO TESTE', 32785), linha('docA', '27/12', 'MERCADO TESTE', -4)]
    const docB = [linha('docB', '27/12', 'MERCADO TESTE', 32785)] // parcela seguinte, texto e valor idênticos
    expect(estornos([...docA, ...docB]).map((n) => n.entidadeId)).toEqual([docA[1]!.entidadeId])
  })

  it('só o CRÉDITO vira estorno; a compra permanece como está', () => {
    const compra = linha('docA', '04/12', 'MERCADO FUTURO', 32785)
    const credito = linha('docA', '04/12', 'MERCADO FUTURO', -4)
    expect(estornos([compra, credito]).map((n) => n.entidadeId)).toEqual([credito.entidadeId])
  })

  it('estorno total da mesma compra também é comprovado (crédito igual à compra)', () => {
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', -5000)])).toHaveLength(1)
  })

  it('sem prova: data diferente, outra fatura, outro estabelecimento ou crédito maior que a compra', () => {
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '11/12', 'LOJA TESTE', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docB', '10/12', 'LOJA TESTE', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'OUTRA LOJA', -100)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', -5001)])).toEqual([])
  })

  it('ambíguo: duas compras candidatas (ou dois créditos) para o mesmo par não provam nada', () => {
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', 7000), linha('docA', '10/12', 'LOJA TESTE', -4)])).toEqual([])
    expect(estornos([linha('docA', '10/12', 'LOJA TESTE', 5000), linha('docA', '10/12', 'LOJA TESTE', -4), linha('docA', '10/12', 'LOJA TESTE', -6)])).toEqual([])
  })

  it('o crédito não cruza parcelas de OUTRA fatura do mesmo cartão (cada fatura é seu próprio documento)', () => {
    const faturaMar = [linha('docMar', '29/11', 'LOJA TESTE 03/10', 10008)]
    const faturaFev = [linha('docFev', '29/11', 'LOJA TESTE 02/10', 10008), linha('docFev', '29/11', 'LOJA TESTE', -81)]
    const r = estornos([...faturaMar, ...faturaFev])
    expect(r).toHaveLength(1)
    expect(r[0]!.parEntidadeId).toBe(faturaFev[0]!.entidadeId)
  })

  it('reemissão: o mesmo documento duas vezes (cópias idênticas) conta como um par só e a prova vale para as duas cópias', () => {
    const c1 = linha('docA', '10/12', 'LOJA TESTE', 5000)
    const k1 = linha('docA', '10/12', 'LOJA TESTE', -100)
    const c2 = { ...c1, entidadeId: ++id, documentoId: 'docA2' }
    const k2 = { ...k1, entidadeId: ++id, documentoId: 'docA2' }
    expect(estornos([c1, k1, c2, k2]).map((n) => n.entidadeId).sort((a, b) => a - b)).toEqual([k1.entidadeId, k2.entidadeId])
  })

  it('compra e crédito de origens que não são o Itaú nunca entram nesta regra', () => {
    const c = { ...linha('docA', '10/12', 'LOJA TESTE', 5000), origemTipo: 'lancamento-fatura-c6' }
    const k = { ...linha('docA', '10/12', 'LOJA TESTE', -100), origemTipo: 'lancamento-fatura-c6' }
    expect(estornos([c, k])).toEqual([])
  })
})
