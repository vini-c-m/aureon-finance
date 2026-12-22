import { describe, expect, it } from 'vitest'
import {
  calcularCandidatas,
  idCandidata,
  type FluxoBtgParaCorrespondencia,
  type LadoCorrespondencia
} from '../../../app/domain/correspondencia-fluxo.js'

const btg = (referencia: string, meio: string, sentido: 'entrada' | 'saida', valorCentavos: number, data = '2026-03-02', contaId = 'conta-a'): FluxoBtgParaCorrespondencia => ({
  referencia,
  meio,
  sentido,
  valorCentavos,
  data,
  contaId
})
const san = (referencia: string, sentido: 'entrada' | 'saida', valorCentavos: number, data = '2026-03-02'): LadoCorrespondencia => ({
  referencia,
  contaId: 'santander',
  sentido,
  valorCentavos,
  data
})

describe('correspondências candidatas BTG × Santander (opção C: coincidência observável, nunca prova)', () => {
  it('PIX recebido no BTG × saída no Santander, mesmo valor e data: candidata de confiança média quando é a única dos dois lados', () => {
    const r = calcularCandidatas([btg('b1', 'pix', 'entrada', 50000)], [san('s1', 'saida', 50000)])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ tipo: 'btg-santander', referenciaBtg: 'b1', referenciaContraparte: 's1', confianca: 'media' })
    expect(r[0]!.criterios).toEqual({ valorIgual: true, dataIgual: true, sentidosOpostos: true, alternativasDoLadoBtg: 1, alternativasDoLadoContraparte: 1 })
  })

  it('CIP debitado no BTG × entrada no Santander: candidata', () => {
    expect(calcularCandidatas([btg('b1', 'cip', 'saida', 20000)], [san('s1', 'entrada', 20000)])).toHaveLength(1)
  })

  it('mesmo sentido, valor diferente em 1 centavo ou data diferente: nenhuma candidata (sem tolerância inventada)', () => {
    expect(calcularCandidatas([btg('b1', 'pix', 'entrada', 50000)], [san('s1', 'entrada', 50000)])).toEqual([])
    expect(calcularCandidatas([btg('b1', 'pix', 'entrada', 50000)], [san('s1', 'saida', 50001)])).toEqual([])
    expect(calcularCandidatas([btg('b1', 'pix', 'entrada', 50000)], [san('s1', 'saida', 50000, '2026-03-03')])).toEqual([])
  })

  it('ambiguidade real: dois lançamentos iguais no Santander para um PIX → duas candidatas de confiança BAIXA, nenhuma escolhida', () => {
    const r = calcularCandidatas([btg('b1', 'pix', 'entrada', 50000)], [san('s1', 'saida', 50000), san('s2', 'saida', 50000)])
    expect(r.map((c) => c.confianca)).toEqual(['baixa', 'baixa'])
    expect(r.every((c) => c.criterios.alternativasDoLadoBtg === 2)).toBe(true)
  })

  it('dois PIX iguais no BTG e dois lançamentos iguais no Santander: quatro candidatas baixas (não presume pareamento 1:1)', () => {
    const r = calcularCandidatas(
      [btg('b1', 'pix', 'entrada', 100), btg('b2', 'pix', 'entrada', 100)],
      [san('s1', 'saida', 100), san('s2', 'saida', 100)]
    )
    expect(r).toHaveLength(4)
    expect(new Set(r.map((c) => c.confianca))).toEqual(new Set(['baixa']))
  })

  it('nunca produz confiança "alta" nem atribui semântica financeira', () => {
    const r = calcularCandidatas([btg('b1', 'pix', 'entrada', 1)], [san('s1', 'saida', 1)])
    expect(['media', 'baixa']).toContain(r[0]!.confianca)
    expect(Object.keys(r[0]!)).toEqual(['id', 'tipo', 'referenciaBtg', 'referenciaContraparte', 'confianca', 'criterios'])
  })

  it('só PIX e CIP concorrem ao Santander: aplicação de fundo e emissão de LCA de mesmo valor não geram candidata', () => {
    const r = calcularCandidatas([btg('b1', 'fundo-aplicacao', 'saida', 100), btg('b2', 'renda-fixa-emissao', 'saida', 100)], [san('s1', 'entrada', 100)])
    expect(r).toEqual([])
  })

  it('determinístico e independente da ordem de entrada; id depende só de tipo e referências', () => {
    const a = [btg('b1', 'pix', 'entrada', 100), btg('b2', 'cip', 'saida', 200)]
    const b = [san('s1', 'saida', 100), san('s2', 'entrada', 200)]
    expect(calcularCandidatas(a, b)).toEqual(calcularCandidatas([...a].reverse(), [...b].reverse()))
    expect(calcularCandidatas(a, b)[0]!.id).toBe(idCandidata('btg-santander', calcularCandidatas(a, b)[0]!.referenciaBtg, calcularCandidatas(a, b)[0]!.referenciaContraparte))
  })
})

describe('correspondências candidatas entre contas BTG', () => {
  it('envio × recebimento de mesmo valor e data em contas técnicas DIFERENTES: candidata', () => {
    const r = calcularCandidatas(
      [btg('e', 'transferencia-btg-envio', 'saida', 3600, '2026-03-05', 'conta-a'), btg('r', 'transferencia-btg-recebimento', 'entrada', 3600, '2026-03-05', 'conta-b')],
      []
    )
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ tipo: 'btg-btg', referenciaBtg: 'e', referenciaContraparte: 'r', confianca: 'media' })
  })

  it('envio e recebimento da MESMA conta técnica não se casam (nada prova duas contas)', () => {
    const r = calcularCandidatas(
      [btg('e', 'transferencia-btg-envio', 'saida', 3600, '2026-03-05', 'conta-a'), btg('r', 'transferencia-btg-recebimento', 'entrada', 3600, '2026-03-05', 'conta-a')],
      []
    )
    expect(r).toEqual([])
  })
})
