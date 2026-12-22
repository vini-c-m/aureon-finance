import { describe, expect, it } from 'vitest'
import { reconciliarLedger, type DocumentoConhecido, type FatoNovo } from '../../../app/domain/equivalencia-fatos.js'

const novo = (indice: number, chave: string, data: string): FatoNovo => ({ indice, chave, data })
const doc = (processamentoId: number, fatos: [string, string, number][]): DocumentoConhecido => ({ processamentoId, fatos: fatos.map(([chave, data, registroId]) => ({ chave, data, registroId })) })
const D1 = '2026-03-02'
const D2 = '2026-03-04'
const D3 = '2026-03-06'
const D4 = '2026-03-10'

describe('reconciliarLedger — dia a dia', () => {
  it('dia idêntico + último dia parcial + dia novo: entra só a diferença', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'b', D2), novo(2, 'tarde', D2), novo(3, 'c', D4)], [doc(1, [['a', D1, 10], ['b', D2, 11]])])
    expect([...r.casados.entries()]).toEqual([[0, 10], [1, 11]])
    expect(r.retidos.size).toBe(0)
    expect(r.motivo).toBeNull()
  })

  it('o novo é que foi baixado no meio do dia: nada entra e nada diverge', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'b', D2)], [doc(1, [['a', D1, 10], ['b', D2, 11], ['tarde', D2, 12], ['c', D4, 13]])])
    expect([...r.casados.keys()]).toEqual([0, 1])
    expect(r.retidos.size).toBe(0)
    expect(r.motivo).toBeNull()
  })

  it('dia intermediário com linha nova não é tratado como dia parcial: fica retido', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'x', D1), novo(2, 'b', D2), novo(3, 'c', D3)], [doc(1, [['a', D1, 10], ['b', D2, 11], ['c', D3, 12]])])
    expect(r.casados.get(0)).toBe(10)
    expect(r.retidos.get(1)).toBe('dia-divergente')
    expect(r.diasDivergentes).toEqual([D1])
    expect(r.motivo).toBe('dia-divergente')
  })

  it('valor corrigido pelo banco: a linha antiga fica, a nova não soma', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'b-corrigido', D2), novo(2, 'c', D3)], [doc(1, [['a', D1, 10], ['b', D2, 11], ['c', D3, 12]])])
    expect(r.retidos.get(1)).toBe('dia-divergente')
    expect([...r.casados.keys()].sort()).toEqual([0, 2])
  })

  it('linha antiga ausente no novo: nada é retido, mas o dia fica divergente', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'c', D3)], [doc(1, [['a', D1, 10], ['b', D2, 11], ['c', D3, 12]])])
    expect(r.retidos.size).toBe(0)
    expect(r.diasDivergentes).toEqual([D2])
    expect(r.motivo).toBe('dia-divergente')
  })

  it('nenhum dia compatível: o documento inteiro fica retido, inclusive dias fora da sobreposição', () => {
    const r = reconciliarLedger([novo(0, 'x', D1), novo(1, 'y', D4)], [doc(1, [['a', D1, 10], ['b', D2, 11]])])
    expect(r.casados.size).toBe(0)
    expect([...r.retidos.keys()]).toEqual([0, 1])
    expect(r.motivo).toBe('sem-dia-compativel')
  })

  it('um dia só, com linha a mais, não prova que é a mesma conta', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'x', D1)], [doc(1, [['a', D1, 10]])])
    expect(r.casados.size).toBe(0)
    expect(r.motivo).toBe('sem-dia-compativel')
  })

  it('extratos contínuos com o dia da emenda parcial: casa o que já existe e entra só a diferença', () => {
    const r = reconciliarLedger([novo(0, 'b', D2), novo(1, 'tarde', D2), novo(2, 'c', D4)], [doc(1, [['a', D1, 10], ['b', D2, 11]])])
    expect([...r.casados.entries()]).toEqual([[0, 11]])
    expect(r.retidos.size).toBe(0)
    expect(r.motivo).toBeNull()
  })

  it('emenda sem dias antes ou depois não é continuação', () => {
    expect(reconciliarLedger([novo(0, 'b', D2), novo(1, 'tarde', D2)], [doc(1, [['a', D1, 10], ['b', D2, 11]])]).motivo).toBe('sem-dia-compativel')
    expect(reconciliarLedger([novo(0, 'b', D2), novo(1, 'tarde', D2), novo(2, 'c', D4)], [doc(1, [['b', D2, 11]])]).motivo).toBe('sem-dia-compativel')
  })

  it('lançamentos gêmeos legítimos casam um a um e o gêmeo novo no dia parcial entra', () => {
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'g', D2), novo(2, 'g', D2), novo(3, 'g', D2)], [doc(1, [['a', D1, 10], ['g', D2, 11], ['g', D2, 12]])])
    expect([...r.casados.entries()]).toEqual([[0, 10], [1, 11], [2, 12]])
    expect(r.retidos.size).toBe(0)
  })

  it('períodos que não se tocam: tudo é novo, sem pendência', () => {
    const r = reconciliarLedger([novo(0, 'c', D4)], [doc(1, [['a', D1, 10], ['b', D2, 11]])])
    expect(r.casados.size).toBe(0)
    expect(r.retidos.size).toBe(0)
    expect(r.motivo).toBeNull()
  })

  it('documentos ligados por equivalência formam um só razão, sem recontar o registro original', () => {
    const v1 = doc(1, [['a', D1, 10], ['b', D2, 11]])
    const v2 = doc(2, [['a', D1, 10], ['b', D2, 11], ['tarde', D2, 12]])
    const r = reconciliarLedger([novo(0, 'a', D1), novo(1, 'b', D2), novo(2, 'tarde', D2)], [v1, v2])
    expect([...r.casados.entries()]).toEqual([[0, 10], [1, 11], [2, 12]])
    expect(r.retidos.size).toBe(0)
  })

  it('dois meses já importados separadamente: o extrato acumulado casa com ambos', () => {
    const r = reconciliarLedger([novo(0, 'a', '2026-02-10'), novo(1, 'b', '2026-03-10'), novo(2, 'c', '2026-04-10')], [doc(1, [['a', '2026-02-10', 10]]), doc(2, [['b', '2026-03-10', 11]])])
    expect([...r.casados.entries()]).toEqual([[0, 10], [1, 11]])
    expect(r.retidos.size).toBe(0)
  })

  it('mês conhecido que diverge por inteiro não some só porque outro mês confere', () => {
    const r = reconciliarLedger([novo(0, 'a', '2026-02-10'), novo(1, 'x', '2026-03-10')], [doc(1, [['a', '2026-02-10', 10]]), doc(2, [['b', '2026-03-10', 11]])])
    expect(r.casados.get(0)).toBe(10)
    expect(r.retidos.get(1)).toBe('dia-divergente')
  })

  it('é determinístico e não depende da ordem das linhas do novo', () => {
    const conhecidos = [doc(1, [['a', D1, 10], ['b', D2, 11]])]
    const f1 = reconciliarLedger([novo(0, 'a', D1), novo(1, 'b', D2), novo(2, 'c', D4)], conhecidos)
    const f2 = reconciliarLedger([novo(2, 'c', D4), novo(1, 'b', D2), novo(0, 'a', D1)], conhecidos)
    expect([...f1.casados.entries()].sort()).toEqual([...f2.casados.entries()].sort())
  })
})
