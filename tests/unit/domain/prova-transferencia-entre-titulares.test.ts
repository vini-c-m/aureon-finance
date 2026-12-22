import { describe, expect, it } from 'vitest'
import { calcularProvasEntreTitulares, type LinhaExtratoEntreTitulares, type PernaBtgEntreTitulares } from '../../../app/domain/prova-transferencia-entre-titulares.js'
import { resolverEfeitoNoEscopo, type FluxoParaDecisao } from '../../../app/domain/decisao-fluxo.js'

/** Contas 100% sintéticas: A = filha (BTG), B = pai (BTG); S1 = conta Santander do pai (ancorada em B). */
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)
const S1 = 'conta-santander-1'
const S2 = 'conta-santander-2'

const perna = (o: Partial<PernaBtgEntreTitulares> & Pick<PernaBtgEntreTitulares, 'referencia' | 'contaId' | 'sentido'>): PernaBtgEntreTitulares => ({ data: '2026-03-10', centavosAbs: 5000, meio: 'pix', titularesCitados: [], ...o })
const linha = (o: Partial<LinhaExtratoEntreTitulares> & Pick<LinhaExtratoEntreTitulares, 'entidadeId' | 'direcao'>): LinhaExtratoEntreTitulares => ({ data: '2026-03-10', centavosAbs: 5000, contaExtratoId: S1, titulares: [A], jaProvadoComoPropria: false, ...o })
const ancoras = new Map([[S1, new Set([B])]])

describe('prova de transferência entre titulares distintos', () => {
  it('BTG × BTG: as duas linhas citam o titular da outra conta, mesmo valor, sentidos opostos, mesmo dia', () => {
    const provas = calcularProvasEntreTitulares(
      [
        perna({ referencia: 'f1', contaId: B, sentido: 'saida', meio: 'transferencia-btg-envio', centavosAbs: 3600, titularesCitados: [A] }),
        perna({ referencia: 'f2', contaId: A, sentido: 'entrada', meio: 'transferencia-btg-recebimento', centavosAbs: 3600, titularesCitados: [B], data: '2026-03-11' })
      ],
      [],
      new Map()
    )
    expect(provas).toEqual([
      { referencia: 'f1', contaId: B, contaContraparteId: A, prova: 'btg-btg', parReferencia: 'f2' },
      { referencia: 'f2', contaId: A, contaContraparteId: B, prova: 'btg-btg', parReferencia: 'f1' }
    ])
  })

  it('BTG × BTG: não prova com valor diferente, dia distante, mesmo sentido, citação de terceiro, citação ausente ou citação ambígua', () => {
    const base = [
      perna({ referencia: 'f1', contaId: B, sentido: 'saida', titularesCitados: [A] }),
      perna({ referencia: 'f2', contaId: A, sentido: 'entrada', titularesCitados: [B] })
    ]
    expect(calcularProvasEntreTitulares(base, [], new Map())).toHaveLength(2) // controle
    const sem = (alt: Partial<PernaBtgEntreTitulares>) => calcularProvasEntreTitulares([base[0]!, { ...base[1]!, ...alt }], [], new Map())
    expect(sem({ centavosAbs: 5001 })).toEqual([])
    expect(sem({ data: '2026-03-13' })).toEqual([])
    expect(sem({ sentido: 'saida' })).toEqual([])
    expect(sem({ titularesCitados: [C] })).toEqual([]) // a outra linha cita um terceiro, não o titular da conta B
    expect(sem({ titularesCitados: [] })).toEqual([])
    expect(sem({ titularesCitados: [B, C] })).toEqual([])
    expect(sem({ meio: 'fundo-resgate' })).toEqual([])
  })

  it('BTG × BTG: uma saída com duas entradas possíveis é ambígua e não prova nada', () => {
    const provas = calcularProvasEntreTitulares(
      [
        perna({ referencia: 'f1', contaId: B, sentido: 'saida', titularesCitados: [A] }),
        perna({ referencia: 'f2', contaId: A, sentido: 'entrada', titularesCitados: [B] }),
        perna({ referencia: 'f3', contaId: A, sentido: 'entrada', titularesCitados: [B], data: '2026-03-11' })
      ],
      [],
      new Map()
    )
    expect(provas).toEqual([])
  })

  it('BTG × Santander ancorado: o extrato cita o titular da conta BTG e a linha BTG cita o dono (ancorado) da conta Santander', () => {
    const provas = calcularProvasEntreTitulares(
      [perna({ referencia: 'f1', contaId: A, sentido: 'entrada', titularesCitados: [B] })],
      [linha({ entidadeId: 7, direcao: 'enviado' })],
      ancoras
    )
    expect(provas).toEqual([{ referencia: 'f1', contaId: A, contaContraparteId: null, prova: 'btg-extrato', parReferencia: 'entidade:7' }])
    // saída do BTG ↔ recebimento no extrato
    expect(
      calcularProvasEntreTitulares([perna({ referencia: 'f2', contaId: A, sentido: 'saida', meio: 'cip', titularesCitados: [B] })], [linha({ entidadeId: 8, direcao: 'recebido' })], ancoras)
    ).toHaveLength(1)
  })

  it('BTG × Santander: sem âncora, âncora ambígua, dono igual ao citado, direção errada ou nome de terceiro não provam', () => {
    const pernas = [perna({ referencia: 'f1', contaId: A, sentido: 'entrada', titularesCitados: [B] })]
    const l = linha({ entidadeId: 7, direcao: 'enviado' })
    expect(calcularProvasEntreTitulares(pernas, [l], new Map())).toEqual([]) // conta Santander sem titularidade provada
    expect(calcularProvasEntreTitulares(pernas, [l], new Map([[S1, new Set([B, C])]]))).toEqual([]) // âncora ambígua
    expect(calcularProvasEntreTitulares(pernas, [l], new Map([[S1, new Set([A])]]))).toEqual([]) // dono = o citado: seria transferência própria, outro caminho
    expect(calcularProvasEntreTitulares(pernas, [{ ...l, direcao: 'recebido' }], ancoras)).toEqual([])
    expect(calcularProvasEntreTitulares(pernas, [{ ...l, titulares: [C] }], ancoras)).toEqual([]) // o extrato cita outra pessoa
    expect(calcularProvasEntreTitulares(pernas, [{ ...l, titulares: [] }], ancoras)).toEqual([])
    expect(calcularProvasEntreTitulares([{ ...pernas[0]!, titularesCitados: [C] }], [l], ancoras)).toEqual([]) // a linha BTG cita outro, não o dono da conta Santander
    expect(calcularProvasEntreTitulares([{ ...pernas[0]!, titularesCitados: [] }], [l], ancoras)).toEqual([])
    expect(calcularProvasEntreTitulares(pernas, [{ ...l, contaExtratoId: S2 }], ancoras)).toEqual([])
  })

  it('BTG × Santander: um lançamento já usado como transferência PRÓPRIA não concorre, e o par que sobra é único', () => {
    const pernas = [perna({ referencia: 'f1', contaId: A, sentido: 'entrada', titularesCitados: [B] })]
    const alvo = linha({ entidadeId: 7, direcao: 'enviado' })
    const propria = linha({ entidadeId: 8, direcao: 'enviado', titulares: [A], jaProvadoComoPropria: true })
    expect(calcularProvasEntreTitulares(pernas, [alvo, propria], ancoras)).toHaveLength(1)
    // sem a marca de "já provado como própria", os dois lançamentos competem pela mesma linha e nada se prova
    expect(calcularProvasEntreTitulares(pernas, [alvo, { ...propria, jaProvadoComoPropria: false }], ancoras)).toEqual([])
  })

  it('BTG × Santander: dois lançamentos igualmente possíveis para a mesma linha, ou duas linhas para o mesmo lançamento, não provam', () => {
    const l1 = linha({ entidadeId: 7, direcao: 'enviado' })
    const l2 = linha({ entidadeId: 9, direcao: 'enviado', data: '2026-03-11' })
    const p1 = perna({ referencia: 'f1', contaId: A, sentido: 'entrada', titularesCitados: [B] })
    const p2 = perna({ referencia: 'f2', contaId: A, sentido: 'entrada', titularesCitados: [B], data: '2026-03-11' })
    expect(calcularProvasEntreTitulares([p1], [l1, l2], ancoras)).toEqual([])
    expect(calcularProvasEntreTitulares([p1, p2], [l1], ancoras)).toEqual([])
  })

  it('a perna BTG já provada contra a outra conta BTG não é reaproveitada contra o extrato', () => {
    const provas = calcularProvasEntreTitulares(
      [
        perna({ referencia: 'f1', contaId: B, sentido: 'saida', titularesCitados: [A] }),
        perna({ referencia: 'f2', contaId: A, sentido: 'entrada', titularesCitados: [B] })
      ],
      [linha({ entidadeId: 7, direcao: 'enviado' })],
      ancoras
    )
    expect(provas.map((p) => p.prova)).toEqual(['btg-btg', 'btg-btg'])
  })
})

describe('efeito da prova entre titulares no escopo', () => {
  const fluxo = (sentido: 'entrada' | 'saida', contaId = A): FluxoParaDecisao => ({ referencia: 'f1', contaId, meio: 'pix', sentido })
  const efeito = (escopo: string[], prova: { contaContraparteId: string | null } | undefined, o: { sentido?: 'entrada' | 'saida'; natureza?: Parameters<typeof resolverEfeitoNoEscopo>[0]['natureza'] } = {}) =>
    resolverEfeitoNoEscopo({ fluxo: fluxo(o.sentido ?? 'entrada'), natureza: o.natureza ?? null, escopo, candidatas: [], contaDoFluxoPorReferencia: new Map(), comprovadoEntreTitulares: prova })

  it('visão de um titular sozinho nunca neutraliza: entrada vira aporte externo e saída vira retirada externa', () => {
    expect(efeito([A], { contaContraparteId: B })).toEqual({ efeito: 'externo-entrada' })
    expect(efeito([A], { contaContraparteId: B }, { sentido: 'saida' })).toEqual({ efeito: 'externo-saida' })
  })

  it('só é interno com as duas contas BTG provadas na seleção (visão consolidada)', () => {
    expect(efeito([A, B], { contaContraparteId: B })).toEqual({ efeito: 'interno' })
    expect(efeito([A, C], { contaContraparteId: B })).toEqual({ efeito: 'externo-entrada' })
  })

  it('outro lado em extrato fora do BTG nunca é interno, nem na visão consolidada', () => {
    expect(efeito([A, B], { contaContraparteId: null })).toEqual({ efeito: 'externo-entrada' })
  })

  it('sem prova segue não resolvido, e a decisão humana ativa prevalece sobre a prova', () => {
    expect(efeito([A, B], undefined)).toEqual({ efeito: 'nao-resolvido', motivo: 'sem-decisao' })
    expect(efeito([A, B], { contaContraparteId: B }, { natureza: 'nao-identificado' })).toEqual({ efeito: 'nao-resolvido', motivo: 'nao-identificado' })
  })
})
