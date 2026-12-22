import { describe, expect, it } from 'vitest'
import {
  sugerirMesPorSequenciaItau, avaliarGrupoFaturas,
  derivarItemDigestFatura,
  paraEscopoFaturaPersistivel,
  relacionarFaturas,
  type EscopoFaturaExtraido
} from '../../../app/domain/escopo-fatura.js'

const CHAVE = new Uint8Array(32).fill(9)
const OUTRA = new Uint8Array(32).fill(3)

function permutacoes<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]]
  return xs.flatMap((x, i) => permutacoes([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]))
}

describe('escopo-fatura — relação entre conteúdos (multiconjunto)', () => {
  it('equivalente, contido e conflito; simétrica', () => {
    expect(relacionarFaturas(['a', 'b'], ['b', 'a'])).toBe('equivalente')
    expect(relacionarFaturas(['a'], ['a', 'b'])).toBe('contido')
    expect(relacionarFaturas(['a', 'b'], ['a'])).toBe('contido')
    expect(relacionarFaturas(['a', 'c'], ['a', 'b'])).toBe('conflito')
  })

  it('itens repetidos legítimos são itens distintos: dois iguais contra um NÃO é equivalente (nunca deduplica por descrição, data ou valor)', () => {
    expect(relacionarFaturas(['a', 'a'], ['a'])).toBe('contido')
    expect(relacionarFaturas(['a', 'a'], ['a', 'a'])).toBe('equivalente')
    expect(relacionarFaturas(['a', 'a', 'b'], ['a', 'b', 'b'])).toBe('conflito')
  })
})

describe('escopo-fatura — avaliação do grupo (função do CONJUNTO, sem vencedor)', () => {
  // Portador comum: corrobora a identidade parcial (sem isso, um grupo com mais de um documento seria indeterminado).
  const doc = (id: string, itens: string[], portadores: string[] = ['p1']) => ({ documentoFisicoId: id, itensDigests: itens, portadoresIds: portadores })

  it('um documento: único', () => {
    expect(avaliarGrupoFaturas([doc('a', ['x'])]).get('a')).toEqual({ estado: 'unico', motivo: null, relacoes: [] })
  })

  it('equivalentes: todos `equivalente`; nenhum é escolhido', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x', 'y']), doc('b', ['y', 'x'])])
    expect([r.get('a')!.estado, r.get('b')!.estado]).toEqual(['equivalente', 'equivalente'])
    expect(r.get('a')!.motivo).toBe('mesmo-conteudo')
  })

  it('conteúdo distinto (um contido no outro): todos `conteudo-distinto`', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x']), doc('b', ['x', 'y'])])
    expect([r.get('a')!.estado, r.get('b')!.estado]).toEqual(['conteudo-distinto', 'conteudo-distinto'])
    expect(r.get('a')!.relacoes).toEqual([{ documentoFisicoId: 'b', relacao: 'contido' }])
  })

  it('conflito derruba TODOS os lados, inclusive os equivalentes entre si (nenhum lado é privilegiado)', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x']), doc('b', ['x']), doc('c', ['z'])])
    for (const id of ['a', 'b', 'c']) expect(r.get(id)!.estado).toBe('conflito')
    expect(r.get('a')!.motivo).toBe('divergencia-no-conteudo')
  })

  it('resultado idêntico em TODAS as permutações da ordem de importação (3 e 4 documentos)', () => {
    const conjuntos = [
      [doc('a', ['x']), doc('b', ['x']), doc('c', ['x', 'y'])],
      [doc('a', ['x']), doc('b', ['x']), doc('c', ['z'])],
      [doc('a', ['x', 'y']), doc('b', ['y', 'x']), doc('c', ['x', 'y']), doc('d', ['y', 'x'])],
      [doc('a', ['x']), doc('b', ['x', 'y']), doc('c', ['x', 'y', 'w']), doc('d', ['x'])]
    ]
    for (const conjunto of conjuntos) {
      const referencia = JSON.stringify([...avaliarGrupoFaturas(conjunto).entries()].sort(([x], [y]) => x.localeCompare(y)))
      for (const p of permutacoes(conjunto)) {
        expect(JSON.stringify([...avaliarGrupoFaturas(p).entries()].sort(([x], [y]) => x.localeCompare(y)))).toBe(referencia)
      }
    }
  })

  it('o resultado depende do conteúdo, não dos ids (hash dos bytes): trocar os ids não muda os estados', () => {
    const a = avaliarGrupoFaturas([doc('zzz', ['x']), doc('aaa', ['x', 'y'])])
    const b = avaliarGrupoFaturas([doc('aaa', ['x']), doc('zzz', ['x', 'y'])])
    expect([a.get('zzz')!.estado, a.get('aaa')!.estado]).toEqual([b.get('aaa')!.estado, b.get('zzz')!.estado])
  })
})

describe('escopo-fatura — identidade PARCIAL do cartão nunca junta grupos em silêncio', () => {
  const doc = (id: string, itens: string[], portadores: string[]) => ({ documentoFisicoId: id, itensDigests: itens, portadoresIds: portadores })

  it('dígitos parciais iguais com portadores DISJUNTOS: colisão — todos `indeterminado`, nenhum comparado', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x'], ['p1']), doc('b', ['x'], ['p2'])])
    for (const id of ['a', 'b']) expect(r.get(id)).toEqual({ estado: 'indeterminado', motivo: 'identidade-colidente', relacoes: [] })
  })

  it('portadores que se corroboram (interseção não vazia) formam grupo normalmente, mesmo com conjuntos diferentes', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x'], ['p1']), doc('b', ['x'], ['p1', 'p2'])])
    expect([r.get('a')!.estado, r.get('b')!.estado]).toEqual(['equivalente', 'equivalente'])
  })

  it('sem portador para corroborar (em qualquer dos lados): identidade insuficiente — todos `indeterminado`', () => {
    const r = avaliarGrupoFaturas([doc('a', ['x'], []), doc('b', ['x'], ['p1'])])
    expect([r.get('a')!.estado, r.get('b')!.estado, r.get('a')!.motivo]).toEqual(['indeterminado', 'indeterminado', 'identidade-insuficiente'])
  })

  it('um terceiro documento colidente contamina o grupo inteiro (nenhum par é decidido em silêncio); em qualquer permutação', () => {
    const docs = [doc('a', ['x'], ['p1']), doc('b', ['x'], ['p1']), doc('c', ['x'], ['p9'])]
    const refer = JSON.stringify([...avaliarGrupoFaturas(docs).entries()].sort(([x], [y]) => x.localeCompare(y)))
    for (const p of permutacoes(docs)) expect(JSON.stringify([...avaliarGrupoFaturas(p).entries()].sort(([x], [y]) => x.localeCompare(y)))).toBe(refer)
    expect([...avaliarGrupoFaturas(docs).values()].every((v) => v.estado === 'indeterminado' && v.motivo === 'identidade-colidente')).toBe(true)
  })

  it('um documento sozinho continua `unico` (a corroboração só importa quando há mais de um documento)', () => {
    expect(avaliarGrupoFaturas([doc('a', ['x'], [])]).get('a')!.estado).toBe('unico')
  })
})

describe('escopo-fatura — persistível protege identificadores', () => {
  const extraido = (over: Partial<EscopoFaturaExtraido> = {}): EscopoFaturaExtraido => ({
    instituicao: 'itau',
    estado: 'registrado',
    motivo: null,
    identidadeEvidencia: 'explicita',
    periodoEvidencia: 'explicita',
    periodoTipo: 'vencimento',
    periodoReferencia: '2026-03-10',
    periodoParcial: null,
    emissaoDeclarada: '2026-03-01',
    itensQuantidade: 2,
    itensTotalCentavos: 3000,
    cartoesBrutos: ['1234.5678'],
    portadoresBrutos: ['1111'],
    itensMaterial: ['LOJA UM|10,00', 'LOJA DOIS|20,00'],
    secoesNaoExtraidas: [],
    ...over
  })

  it('nenhum cartão nem item em claro; HMAC estável para a mesma chave e diferente para outra', () => {
    const p = paraEscopoFaturaPersistivel(extraido(), CHAVE)
    const json = JSON.stringify(p)
    expect(json).not.toContain('1234')
    expect(json).not.toContain('5678')
    expect(json).not.toContain('LOJA')
    expect(p.identidadeId).toMatch(/^[0-9a-f]{64}$/)
    expect(p.itensDigests).toHaveLength(2)
    expect(paraEscopoFaturaPersistivel(extraido(), CHAVE)).toEqual(p)
    expect(paraEscopoFaturaPersistivel(extraido(), OUTRA).identidadeId).not.toBe(p.identidadeId)
    expect(derivarItemDigestFatura(CHAVE, 'itau', 'x')).not.toBe(derivarItemDigestFatura(CHAVE, 'c6', 'x'))
  })

  it('portadores só como HMAC opaco', () => {
    const p = paraEscopoFaturaPersistivel(extraido(), CHAVE)
    expect(p.portadoresIds).toHaveLength(1)
    expect(JSON.stringify(p)).not.toContain('1111')
  })

  it('identidade só é derivada quando o documento a prova de forma explícita e por UM cartão (C6 parcial: identidade nula)', () => {
    const c6 = paraEscopoFaturaPersistivel(extraido({ instituicao: 'c6', estado: 'indeterminado', motivo: 'periodo-sem-ano', identidadeEvidencia: 'parcial', periodoEvidencia: 'parcial', periodoTipo: null, periodoReferencia: null, periodoParcial: '03-10', cartoesBrutos: ['1111', '2222'], portadoresBrutos: [], itensMaterial: null }), CHAVE)
    expect(c6.identidadeId).toBeNull()
    expect(c6.cartoesIds).toHaveLength(2)
    expect(c6.itensDigests).toBeNull()
    expect(paraEscopoFaturaPersistivel(extraido({ cartoesBrutos: ['1234.5678', '1234.9999'] }), CHAVE).identidadeId).toBeNull()
  })
})

describe('sugerirMesPorSequenciaItau', () => {
  const m = (mes: number, ano = 2026) => ({ ano, mes })
  it('sugere o único mês que falta entre vizinhos, inclusive na virada do ano', () => {
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(1), m(3)], emissaoDeclarada: null })).toEqual(m(2))
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(2), m(12, 2025)], emissaoDeclarada: '2026-01-02' })).toEqual(m(1))
  })
  it('sem lacuna única, ou com emissão que não combina, não sugere nada', () => {
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(3)], emissaoDeclarada: null })).toBeNull()
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(1), m(2)], emissaoDeclarada: null })).toBeNull()
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(1), m(3), m(5)], emissaoDeclarada: null })).toBeNull()
    expect(sugerirMesPorSequenciaItau({ mesesConhecidos: [m(1), m(3)], emissaoDeclarada: '2026-05-01' })).toBeNull()
  })
})
