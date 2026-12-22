import { describe, expect, it } from 'vitest'
import { casarFatos, chaveDoFato, dataDoFato, type DocumentoConhecido, type FatoNovo } from '../../../app/domain/equivalencia-fatos.js'

const ledger = { modo: 'ledger', campoData: 'data' } as const
const snapshot = { modo: 'snapshot' } as const
const novo = (indice: number, chave: string, data: string | null = null): FatoNovo => ({ indice, chave, data })
const doc = (processamentoId: number, fatos: [string, string | null, number][]): DocumentoConhecido => ({
  processamentoId,
  fatos: fatos.map(([chave, data, registroId]) => ({ chave, data, registroId }))
})

describe('chaveDoFato — identidade financeira, nunca documental', () => {
  it('ignora ordem das propriedades e o documentoFisicoId; normaliza undefined e datas como o banco', () => {
    const a = { data: '2026-03-02', valor: -50, descricao: 'X', documentoFisicoId: 'AAA' }
    const b = { documentoFisicoId: 'BBB', descricao: 'X', valor: -50, data: '2026-03-02', extra: undefined }
    expect(chaveDoFato(a)).toBe(chaveDoFato(b))
    expect(chaveDoFato({ d: new Date('2026-03-02T00:00:00.000Z') })).toBe(chaveDoFato({ d: '2026-03-02T00:00:00.000Z' }))
  })
  it('fatos diferentes (valor, descrição, data) têm chaves diferentes', () => {
    const base = { data: '2026-03-02', valor: -50, descricao: 'X' }
    expect(chaveDoFato(base)).not.toBe(chaveDoFato({ ...base, valor: -50.01 }))
    expect(chaveDoFato(base)).not.toBe(chaveDoFato({ ...base, descricao: 'Y' }))
    expect(chaveDoFato(base)).not.toBe(chaveDoFato({ ...base, data: '2026-03-03' }))
  })
  it('dataDoFato só aceita ISO yyyy-mm-dd', () => {
    expect(dataDoFato({ data: '2026-03-02' }, 'data')).toBe('2026-03-02')
    expect(dataDoFato({ data: '02/03/2026' }, 'data')).toBeNull()
    expect(dataDoFato({}, 'data')).toBeNull()
    expect(dataDoFato(null, 'data')).toBeNull()
  })
})

describe('casarFatos — ledger (janela de datas comum com concordância exata)', () => {
  it('conteúdo idêntico casa um-para-um com os registros ORIGINAIS', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02'), novo(1, 'b', '2026-03-03')], [doc(1, [['a', '2026-03-02', 10], ['b', '2026-03-03', 11]])])
    expect([...r.entries()]).toEqual([[0, 10], [1, 11]])
  })
  it('estende: só o que está na janela comum casa; o fato além do período conhecido continua novo', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02'), novo(1, 'b', '2026-03-03'), novo(2, 'c', '2026-03-10')], [doc(1, [['a', '2026-03-02', 10], ['b', '2026-03-03', 11]])])
    expect([...r.keys()].sort()).toEqual([0, 1])
  })
  it('contido: o documento menor casa inteiro dentro do maior', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02')], [doc(1, [['a', '2026-03-02', 10], ['b', '2026-03-10', 11]])])
    expect([...r.entries()]).toEqual([[0, 10]])
  })
  it('mesmo dia com fatos diferentes (outra conta/correção) é divergência: nada casa', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02'), novo(1, 'x', '2026-03-02')], [doc(1, [['a', '2026-03-02', 10]])])
    expect(r.size).toBe(0)
  })
  it('janelas que não se tocam não casam; fato igual em data distinta é fato distinto', () => {
    expect(casarFatos(ledger, [novo(0, 'a', '2026-04-02')], [doc(1, [['a', '2026-03-02', 10]])]).size).toBe(0)
  })
  it('duplicatas legítimas (multiconjunto): dois fatos iguais casam com dois originais, nunca colapsam', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02'), novo(1, 'a', '2026-03-02')], [doc(1, [['a', '2026-03-02', 10], ['a', '2026-03-02', 11]])])
    expect([...r.entries()]).toEqual([[0, 10], [1, 11]])
    // se o conhecido tem UM só e o novo tem dois no mesmo dia, os conjuntos divergem: nada casa
    expect(casarFatos(ledger, [novo(0, 'a', '2026-03-02'), novo(1, 'a', '2026-03-02')], [doc(1, [['a', '2026-03-02', 10]])]).size).toBe(0)
  })
  it('sem data confiável em qualquer lado, não há janela comprovada: nada casa', () => {
    expect(casarFatos(ledger, [novo(0, 'a', null)], [doc(1, [['a', '2026-03-02', 10]])]).size).toBe(0)
    expect(casarFatos(ledger, [novo(0, 'a', '2026-03-02')], [doc(1, [['a', null, 10]])]).size).toBe(0)
  })
  it('o primeiro documento conhecido que concorda vence (determinismo)', () => {
    const r = casarFatos(ledger, [novo(0, 'a', '2026-03-02')], [doc(1, [['a', '2026-03-02', 10]]), doc(2, [['a', '2026-03-02', 20]])])
    expect(r.get(0)).toBe(10)
  })
})

describe('casarFatos — snapshot (multiconjunto inteiro idêntico)', () => {
  it('conjunto idêntico casa tudo', () => {
    const r = casarFatos(snapshot, [novo(0, 'p1'), novo(1, 'p2')], [doc(1, [['p2', null, 21], ['p1', null, 20]])])
    expect([...r.entries()]).toEqual([[0, 20], [1, 21]])
  })
  it('qualquer diferença (um fato a mais, a menos ou alterado) não casa NADA', () => {
    expect(casarFatos(snapshot, [novo(0, 'p1'), novo(1, 'p2')], [doc(1, [['p1', null, 20]])]).size).toBe(0)
    expect(casarFatos(snapshot, [novo(0, 'p1')], [doc(1, [['p1', null, 20], ['p2', null, 21]])]).size).toBe(0)
    expect(casarFatos(snapshot, [novo(0, 'p1'), novo(1, 'p2')], [doc(1, [['p1', null, 20], ['p3', null, 22]])]).size).toBe(0)
  })
  it('sem fatos novos ou sem documentos conhecidos, nada casa', () => {
    expect(casarFatos(snapshot, [], [doc(1, [['p1', null, 20]])]).size).toBe(0)
    expect(casarFatos(snapshot, [novo(0, 'p1')], []).size).toBe(0)
  })
})
