import { describe, expect, it } from 'vitest'
import { emissorNomeadoNoLancamento, provarPagamentosDeFatura, type EvidenciaPagamentoEmissor, type LancamentoSaidaParaProva } from '../../../app/domain/evidencia-pagamento-fatura.js'

/** Prova documental de pagamento de fatura por boleto. Dados 100% sintéticos. */
const L = (id: number, data: string, centavos: number, texto: string): LancamentoSaidaParaProva => ({ id, data, centavos, textoNormalizado: texto })
const E = (o: Partial<EvidenciaPagamentoEmissor> & Pick<EvidenciaPagamentoEmissor, 'chave'>): EvidenciaPagamentoEmissor => ({
  emissor: 'itau', criterio: 'pagamento-declarado-pela-fatura-seguinte', centavos: 1000000, dataExata: '2026-03-02', vencimento: null, ...o
})
const BOLETO_ITAU = 'pagamento de boleto outros bancos itau unibanco holding s.a'

describe('emissorNomeadoNoLancamento', () => {
  it('reconhece o emissor só pelo NOME do beneficiário', () => {
    expect(emissorNomeadoNoLancamento(BOLETO_ITAU)).toBe('itau')
    expect(emissorNomeadoNoLancamento('itau unibanco holding s.a.')).toBe('itau')
    expect(emissorNomeadoNoLancamento('banco c6 s.a.')).toBe('c6')
  })
  it('nome de pessoa, comerciante ou outro banco não é emissor', () => {
    expect(emissorNomeadoNoLancamento('pix enviado fulano de tal')).toBeNull()
    expect(emissorNomeadoNoLancamento('pagamento de boleto colegio visao')).toBeNull()
    expect(emissorNomeadoNoLancamento('banco do brasil consorcio')).toBeNull()
  })
})

describe('provarPagamentosDeFatura', () => {
  it('pagamento declarado pelo emissor (mesmo valor, MESMA data) + beneficiário = emissor → provado', () => {
    const r = provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, BOLETO_ITAU)], [E({ chave: 'itau-mar:pag' })])
    expect(r).toEqual([{ lancamentoId: 1, emissor: 'itau', criterio: 'pagamento-declarado-pela-fatura-seguinte', evidenciaChave: 'itau-mar:pag' }])
  })

  it('total impresso da fatura, dentro de 7 dias do vencimento, + beneficiário = emissor → provado', () => {
    const e = E({ chave: 'itau-mar:total', criterio: 'total-impresso-na-janela-do-vencimento', dataExata: null, vencimento: '2026-03-01' })
    expect(provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, BOLETO_ITAU)], [e])).toHaveLength(1)
    expect(provarPagamentosDeFatura([L(1, '2026-03-08', 1000000, BOLETO_ITAU)], [e])).toHaveLength(1)
  })

  it('NEGATIVO: valor igual mas SEM nomear o emissor (PIX a terceiro) nunca é pagamento de fatura', () => {
    expect(provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, 'pix enviado fulano de tal')], [E({ chave: 'a' })])).toEqual([])
  })

  it('NEGATIVO: emissor nomeado, valor diferente em 1 centavo → não prova', () => {
    expect(provarPagamentosDeFatura([L(1, '2026-03-02', 1000001, BOLETO_ITAU)], [E({ chave: 'a' })])).toEqual([])
  })

  it('NEGATIVO: pagamento declarado exige a MESMA data (1 dia de diferença não prova)', () => {
    expect(provarPagamentosDeFatura([L(1, '2026-03-03', 1000000, BOLETO_ITAU)], [E({ chave: 'a' })])).toEqual([])
  })

  it('NEGATIVO: fora da janela de 7 dias do vencimento não prova pelo total', () => {
    const e = E({ chave: 't', criterio: 'total-impresso-na-janela-do-vencimento', dataExata: null, vencimento: '2026-03-01' })
    expect(provarPagamentosDeFatura([L(1, '2026-03-09', 1000000, BOLETO_ITAU)], [e])).toEqual([])
  })

  it('NEGATIVO: emissor diferente do da evidência (boleto ao C6 não prova fatura Itaú)', () => {
    expect(provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, 'banco c6 s.a.')], [E({ chave: 'a', emissor: 'itau' })])).toEqual([])
  })

  it('NEGATIVO (ambiguidade): dois lançamentos iguais no mesmo dia para a mesma evidência → nenhum é provado', () => {
    const r = provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, BOLETO_ITAU), L(2, '2026-03-02', 1000000, BOLETO_ITAU)], [E({ chave: 'a' })])
    expect(r).toEqual([])
  })

  it('duas evidências do mesmo pagamento (declarado + total) apontando ao MESMO lançamento corroboram — prevalece a declarada', () => {
    const declarada = E({ chave: 'decl' })
    const total = E({ chave: 'tot', criterio: 'total-impresso-na-janela-do-vencimento', dataExata: null, vencimento: '2026-03-01' })
    const r = provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, BOLETO_ITAU)], [total, declarada])
    expect(r).toHaveLength(1)
    expect(r[0]!.criterio).toBe('pagamento-declarado-pela-fatura-seguinte')
  })

  it('um boleto Itaú sem fatura correspondente (outro valor) fica de fora, sem afetar o provado', () => {
    const r = provarPagamentosDeFatura([L(1, '2026-03-02', 1000000, BOLETO_ITAU), L(2, '2026-02-25', 1693380, BOLETO_ITAU)], [E({ chave: 'a' })])
    expect(r.map((p) => p.lancamentoId)).toEqual([1])
  })

  it('C6: linha "Pag Fatura Boleto" da própria fatura C6 (mesma data e valor) + "BANCO C6 S.A." → provado', () => {
    const e = E({ chave: 'c6:1', emissor: 'c6', criterio: 'pagamento-declarado-na-fatura-c6', centavos: 547394, dataExata: '2026-02-10' })
    expect(provarPagamentosDeFatura([L(1, '2026-02-10', 547394, 'banco c6 s.a.')], [e])).toHaveLength(1)
  })
})
