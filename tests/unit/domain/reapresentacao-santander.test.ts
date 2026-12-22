import { describe, expect, it } from 'vitest'
import {
  avaliarReapresentacaoSantander,
  chaveDoFatoSemCartao,
  impressaoDocumentalSantander,
  parearSemCartao,
  saoFaturasDeAnosDiferentes,
  type DocumentoSantanderParaImpressao
} from '../../../app/domain/reapresentacao-santander.js'
import { chaveDoFato } from '../../../app/domain/equivalencia-fatos.js'

const doc = (extra: Partial<DocumentoSantanderParaImpressao> = {}): DocumentoSantanderParaImpressao => ({
  vencimentoOriginal: '15/04/2026',
  cobertura: { inicioOriginal: '01/03/2026', fimOriginal: '31/03/2026' },
  resumoDeclarado: { despesasBrasil: 380, despesasExterior: 0, pagamentos: 100, creditos: 0 },
  produtoObservado: 'UNIQUE VISA',
  titularObservado: 'PESSOA A',
  ...extra
})
const fato = (descricao: string, valor: number, cartao: string | null = '1111', extra: Record<string, unknown> = {}) => ({
  natureza: 'compra', titularObservado: 'PESSOA A', cartaoObservado: cartao, produtoObservado: null, dataOriginal: '06/03', descricao, parcela: null, valorReais: valor, valorDolares: null, internacional: false, ...extra
})

describe('impressão documental', () => {
  it('é estável, depende de vencimento, cobertura, resumo, produto e titular — e não existe sem vencimento ou sem resumo impresso', () => {
    expect(impressaoDocumentalSantander(doc())).toBe(impressaoDocumentalSantander(doc()))
    for (const mudanca of [{ vencimentoOriginal: '15/05/2026' }, { produtoObservado: 'OUTRO' }, { titularObservado: 'PESSOA B' }, { cobertura: null }, { resumoDeclarado: { despesasBrasil: 381, despesasExterior: 0, pagamentos: 100, creditos: 0 } }]) {
      expect(impressaoDocumentalSantander(doc(mudanca))).not.toBe(impressaoDocumentalSantander(doc()))
    }
    expect(impressaoDocumentalSantander(doc({ vencimentoOriginal: null }))).toBeNull()
    expect(impressaoDocumentalSantander(doc({ resumoDeclarado: null }))).toBeNull()
  })
})

describe('chave sem cartão: só cartão e titular saem; o resto do fato continua identificando', () => {
  it('ignora cartão e titular, mas diferencia valor, data, descrição e parcela', () => {
    expect(chaveDoFatoSemCartao(fato('LOJA', 10, '1111'))).toBe(chaveDoFatoSemCartao(fato('LOJA', 10, '2222', { titularObservado: 'PESSOA B' })))
    expect(chaveDoFatoSemCartao(fato('LOJA', 10))).not.toBe(chaveDoFatoSemCartao(fato('LOJA', 11)))
    expect(chaveDoFatoSemCartao(fato('LOJA', 10))).not.toBe(chaveDoFatoSemCartao(fato('LOJA', 10, '1111', { dataOriginal: '07/03' })))
    expect(chaveDoFatoSemCartao(fato('LOJA', 10))).not.toBe(chaveDoFatoSemCartao(fato('OUTRA', 10)))
    expect(chaveDoFatoSemCartao(fato('LOJA', 10))).not.toBe(chaveDoFatoSemCartao(fato('LOJA', 10, '1111', { parcela: { parcelaAtual: 1, totalParcelas: 2, textoOriginal: '01/02' } })))
  })
  it('a chave financeira completa continua distinguindo o cartão (a identidade existente não foi relaxada)', () => {
    expect(chaveDoFato(fato('LOJA', 10, '1111'))).not.toBe(chaveDoFato(fato('LOJA', 10, '2222')))
  })
})

describe('veredito: equivalência só com as DUAS provas', () => {
  const imp = impressaoDocumentalSantander(doc())
  const base = ['a', 'b', 'c']
  it('mesmos lançamentos + mesma impressão = equivalente', () => {
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: ['c', 'a', 'b'] }, [{ impressao: imp, chavesSemCartao: base }])).toEqual({ tipo: 'equivalente', conhecido: 0 })
  })
  it('mesmos lançamentos mas impressão diferente ou incomparável = retida (nunca equivalente, nunca nova)', () => {
    const outra = impressaoDocumentalSantander(doc({ vencimentoOriginal: '15/05/2026' }))
    expect(avaliarReapresentacaoSantander({ impressao: outra, chavesSemCartao: base }, [{ impressao: imp, chavesSemCartao: base }])).toEqual({ tipo: 'reter', motivo: 'mesmos-lancamentos-sem-prova-documental', conhecido: 0 })
    expect(avaliarReapresentacaoSantander({ impressao: null, chavesSemCartao: base }, [{ impressao: imp, chavesSemCartao: base }])).toMatchObject({ tipo: 'reter', motivo: 'mesmos-lancamentos-sem-prova-documental' })
  })
  it('mesma impressão mas lançamentos diferentes = retida (conflito de conteúdo)', () => {
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: ['a', 'b', 'x'] }, [{ impressao: imp, chavesSemCartao: base }])).toEqual({ tipo: 'reter', motivo: 'mesma-fatura-conteudo-diferente', conhecido: 0 })
  })
  it('impressão diferente e lançamentos diferentes (ou parcialmente parecidos) = sem relação: fluxo normal', () => {
    const outra = impressaoDocumentalSantander(doc({ vencimentoOriginal: '15/05/2026' }))
    expect(avaliarReapresentacaoSantander({ impressao: outra, chavesSemCartao: ['a', 'b', 'x'] }, [{ impressao: imp, chavesSemCartao: base }])).toEqual({ tipo: 'sem-relacao' })
    expect(avaliarReapresentacaoSantander({ impressao: null, chavesSemCartao: ['a'] }, [{ impressao: null, chavesSemCartao: base }])).toEqual({ tipo: 'sem-relacao' })
  })
  it('multiconjunto: lançamentos idênticos legítimos contam por quantidade (dois iguais ≠ um), nunca por presença', () => {
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: ['a', 'a', 'b'] }, [{ impressao: imp, chavesSemCartao: ['a', 'b', 'b'] }])).toMatchObject({ tipo: 'reter', motivo: 'mesma-fatura-conteudo-diferente' })
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: ['a', 'a', 'b'] }, [{ impressao: imp, chavesSemCartao: ['b', 'a', 'a'] }])).toMatchObject({ tipo: 'equivalente' })
  })
  it('sem lançamentos novos não há relação; equivalência vence retenção entre vários conhecidos', () => {
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: [] }, [{ impressao: imp, chavesSemCartao: [] }])).toEqual({ tipo: 'sem-relacao' })
    const outra = impressaoDocumentalSantander(doc({ vencimentoOriginal: '15/05/2026' }))
    expect(avaliarReapresentacaoSantander({ impressao: imp, chavesSemCartao: base }, [{ impressao: outra, chavesSemCartao: base }, { impressao: imp, chavesSemCartao: base }])).toEqual({ tipo: 'equivalente', conhecido: 1 })
  })
})

describe('pareamento um para um', () => {
  it('cada fato novo casa com UM fato conhecido; duplicatas legítimas não colapsam', () => {
    const pares = parearSemCartao(['a', 'a', 'b'], ['b', 'a', 'a'])
    expect([...pares.entries()].sort()).toEqual([[0, 1], [1, 2], [2, 0]])
    expect(parearSemCartao(['a', 'a'], ['a']).size).toBe(1)
  })
})

describe('Regra de domínio', () => {
  it('onze meses ou mais, com os dois vencimentos legíveis', () => {
    expect(saoFaturasDeAnosDiferentes('16/12/2026', '16/12/2027')).toBe(true)
    expect(saoFaturasDeAnosDiferentes('16/12/2027', '15/11/2026')).toBe(true)
    expect(saoFaturasDeAnosDiferentes('16/12/2026', '15/01/2027')).toBe(false) // virada de ano não é outro ano
    for (const [a, b] of [['16/12/2026', null], [undefined, '16/12/2027'], ['16/12', '16/12/2027'], ['16/13/2026', '16/12/2028']]) expect(saoFaturasDeAnosDiferentes(a, b)).toBe(false)
  })
  it('a guarda de fatura conferida pela pessoa também não retém a fatura de outro ano; a do mesmo ano segue retida', () => {
    const conhecido = [{ impressao: 'x', chavesSemCartao: ['a', 'b'], vencimento: '16/12/2026' }]
    expect(avaliarReapresentacaoSantander({ impressao: 'y', chavesSemCartao: ['a', 'b'], vencimento: '16/12/2027' }, conhecido)).toEqual({ tipo: 'sem-relacao' })
    expect(avaliarReapresentacaoSantander({ impressao: 'y', chavesSemCartao: ['a', 'b'], vencimento: '16/01/2027' }, conhecido)).toMatchObject({ tipo: 'reter' })
    expect(avaliarReapresentacaoSantander({ impressao: 'y', chavesSemCartao: ['a', 'b'], vencimento: null }, conhecido)).toMatchObject({ tipo: 'reter' })
  })
})
