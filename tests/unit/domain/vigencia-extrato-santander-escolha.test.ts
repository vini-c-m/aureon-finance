import { describe, expect, it } from 'vitest'
import {
  avaliarElegibilidadeEscolhaSantander,
  decidirGrupoComEscolhaSantander,
  type DocumentoParaVigencia,
  type ResumoDiaVigencia
} from '../../../app/domain/vigencia-extrato-santander.js'

/** Escolha explícita de um extrato (resolução humana): regras puras. Conteúdo sintético. */
const dia = (data: string, itens: string[]): ResumoDiaVigencia => ({ data, quantidade: itens.length, liquidoCentavos: itens.length * 100, digest: [...itens].sort().join('|') })
const T10 = ['2026-03-02', '2026-03-03', '2026-03-10']
const T31 = [...T10, '2026-03-31']
const BASE = [dia('2026-03-02', ['a']), dia('2026-03-03', ['b']), dia('2026-03-10', ['d'])]
const doc = (id: string, tabela: string[], resumo: ResumoDiaVigencia[]): DocumentoParaVigencia => ({ documentoFisicoId: id, diasTabelaSaldos: tabela, resumoDias: resumo, resumoDisponivel: true })

describe('avaliarElegibilidadeEscolhaSantander', () => {
  it('grupo em conflito (3 documentos): qualquer um pode ser escolhido', () => {
    const docs = [doc('A', T31, BASE), doc('B', T31, [dia('2026-03-02', ['a', 'X']), BASE[1]!, BASE[2]!]), doc('C', T31, [BASE[0]!, dia('2026-03-03', ['b', 'Y']), BASE[2]!])]
    for (const id of ['A', 'B', 'C']) expect(avaliarElegibilidadeEscolhaSantander(docs, id)).toEqual({ elegivel: true })
  })

  it('sem conflito: só a classe de MAIOR cobertura (vigente ou equivalente); o de menor cobertura é recusado', () => {
    const docs = [doc('A', T31, BASE), doc('B', T31, BASE), doc('P', T10, BASE)]
    expect(avaliarElegibilidadeEscolhaSantander(docs, 'A')).toEqual({ elegivel: true })
    expect(avaliarElegibilidadeEscolhaSantander(docs, 'B')).toEqual({ elegivel: true }) // equivalente a A
    expect(avaliarElegibilidadeEscolhaSantander(docs, 'P')).toEqual({ elegivel: false, motivo: 'menor-cobertura' })
  })

  it('documento fora do grupo e grupo de um só documento', () => {
    expect(avaliarElegibilidadeEscolhaSantander([doc('A', T31, BASE), doc('B', T31, BASE)], 'Z')).toEqual({ elegivel: false, motivo: 'documento-fora-do-grupo' })
    expect(avaliarElegibilidadeEscolhaSantander([doc('A', T31, BASE)], 'A')).toEqual({ elegivel: false, motivo: 'grupo-sem-escolha' })
  })
})

describe('decidirGrupoComEscolhaSantander', () => {
  it('o escolhido é o único vigente; TODOS os demais ficam substituídos por decisão humana (nada é comparado nem copiado)', () => {
    const docs = [doc('C', T31, BASE), doc('A', T31, BASE), doc('B', T10, BASE), doc('D', T31, [dia('2026-03-02', ['zzz'])])]
    const r = decidirGrupoComEscolhaSantander(docs, 'B')
    expect(r.get('B')).toMatchObject({ estado: 'vigente', motivo: 'decisao-humana' })
    for (const id of ['A', 'C', 'D']) expect(r.get(id)).toMatchObject({ estado: 'substituido', motivo: 'decisao-humana', relacionadoId: 'B' })
    expect([...r.values()].filter((d) => d.estado === 'vigente')).toHaveLength(1)
  })

  it('independe da ordem dos documentos', () => {
    const docs = [doc('A', T31, BASE), doc('B', T31, BASE), doc('C', T31, BASE)]
    const a = JSON.stringify([...decidirGrupoComEscolhaSantander(docs, 'C').entries()])
    const b = JSON.stringify([...decidirGrupoComEscolhaSantander([...docs].reverse(), 'C').entries()])
    expect(a).toBe(b)
  })
})
