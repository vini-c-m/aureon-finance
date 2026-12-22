import { describe, expect, it } from 'vitest'
import {
  decidirGrupoVigenciaSantander,
  type DocumentoParaVigencia,
  type ResumoDiaVigencia
} from '../../../app/domain/vigencia-extrato-santander.js'

/** A escolha entre equivalentes preserva as decisões manuais do usuário (contagem por documento). Conteúdo sintético. */
const dia = (data: string, itens: string[]): ResumoDiaVigencia => ({ data, quantidade: itens.length, liquidoCentavos: itens.length * 100, digest: [...itens].sort().join('|') })
const TABELA_10 = ['2026-03-02', '2026-03-03', '2026-03-09', '2026-03-10']
const TABELA_31 = [...TABELA_10, '2026-03-31']
const BASE = [dia('2026-03-02', ['a']), dia('2026-03-03', ['b', 'c']), dia('2026-03-10', ['d'])]
const doc = (id: string, tabela: string[], resumo: ResumoDiaVigencia[]): DocumentoParaVigencia => ({ documentoFisicoId: id, diasTabelaSaldos: tabela, resumoDias: resumo, resumoDisponivel: true })

function permutacoes<T>(l: readonly T[]): T[][] {
  return l.length <= 1 ? [[...l]] : l.flatMap((x, i) => permutacoes([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r]))
}

describe('vigência Santander — a escolha entre equivalentes preserva as decisões do usuário', () => {
  const docs = () => [doc('A', TABELA_31, BASE), doc('B', TABELA_31, BASE), doc('C', TABELA_31, BASE)]

  it('vigente = o equivalente com MAIS decisões manuais, em qualquer ordem e com qualquer vigente atual', () => {
    const decisoes = new Map([['B', 3], ['C', 1]])
    for (const atual of [null, 'A', 'B', 'C']) {
      for (const p of permutacoes(docs())) {
        const r = decidirGrupoVigenciaSantander(p, atual, decisoes)
        expect(r.get('B')?.estado).toBe('vigente')
        expect(r.get('A')).toMatchObject({ estado: 'equivalente', relacionadoId: 'B' })
        expect(r.get('C')).toMatchObject({ estado: 'equivalente', relacionadoId: 'B' })
      }
    }
  })

  it('empate de decisões: permanece o vigente atual, se ele empata; senão o de menor id entre os empatados', () => {
    const empate = new Map([['B', 2], ['C', 2]])
    expect(decidirGrupoVigenciaSantander(docs(), 'C', empate).get('C')?.estado).toBe('vigente')
    expect(decidirGrupoVigenciaSantander(docs(), 'A', empate).get('B')?.estado).toBe('vigente') // A não empata
    expect(decidirGrupoVigenciaSantander(docs(), null, empate).get('B')?.estado).toBe('vigente')
  })

  it('sem decisões em nenhum: comportamento anterior (o atual permanece; senão o menor id)', () => {
    expect(decidirGrupoVigenciaSantander(docs(), 'C', new Map()).get('C')?.estado).toBe('vigente')
    expect(decidirGrupoVigenciaSantander(docs(), null, new Map()).get('A')?.estado).toBe('vigente')
  })

  it('decisões NÃO alteram a escolha por cobertura (extensão) nem o conflito', () => {
    const maior = [...BASE, dia('2026-03-31', ['y'])]
    const cadeia = [doc('A', TABELA_10, BASE), doc('B', TABELA_31, maior)]
    expect(decidirGrupoVigenciaSantander(cadeia, null, new Map([['A', 9]])).get('B')?.estado).toBe('vigente') // a decisão de A fica exposta (repositório), não decide
    const conflito = [doc('A', TABELA_31, BASE), doc('B', TABELA_31, [BASE[0]!, dia('2026-03-03', ['b', 'X']), BASE[2]!])]
    const r = decidirGrupoVigenciaSantander(conflito, null, new Map([['A', 9]]))
    expect([...r.values()].map((d) => d.estado)).toEqual(['conflito', 'conflito'])
  })
})
