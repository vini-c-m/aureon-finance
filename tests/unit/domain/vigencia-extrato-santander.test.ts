import { describe, expect, it } from 'vitest'
import {
  decidirGrupoVigenciaSantander,
  decidirVigenciaSantander,
  type DocumentoParaVigencia,
  type ResumoDiaVigencia
} from '../../../app/domain/vigencia-extrato-santander.js'

/**
 * Regra pura de vigência Santander. Conteúdo 100% sintético: o digest é opaco para a regra (aqui, uma
 * string derivada dos itens fictícios). Nada de emissão, nome de arquivo ou texto de complemento.
 */
const dia = (data: string, itens: string[], liquido = itens.length * 100): ResumoDiaVigencia => ({
  data,
  quantidade: itens.length,
  liquidoCentavos: liquido,
  digest: [...itens].sort().join('|')
})
const TABELA_ATE_10 = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-09', '2026-03-10']
const TABELA_ATE_31 = [...TABELA_ATE_10, '2026-03-11', '2026-03-12', '2026-03-13', '2026-03-31']

function doc(id: string, tabela: string[], resumo: ResumoDiaVigencia[], resumoDisponivel = true): DocumentoParaVigencia {
  return { documentoFisicoId: id, diasTabelaSaldos: tabela, resumoDias: resumo, resumoDisponivel }
}
const BASE = [dia('2026-03-02', ['a']), dia('2026-03-05', ['b', 'c']), dia('2026-03-10', ['d'])]

describe('vigência Santander — documentos equivalentes', () => {
  it('mesma tabela e mesmo conteúdo em todos os dias → equivalente (reemissão com bytes diferentes)', () => {
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, BASE))).toEqual({ decisao: 'equivalente' })
  })
  it('a ordem dos dias/itens não importa (multiconjunto)', () => {
    const embaralhado = [BASE[2]!, BASE[0]!, dia('2026-03-05', ['c', 'b'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, embaralhado))).toEqual({ decisao: 'equivalente' })
  })
  it('mês sem lançamentos e mesma tabela → equivalente', () => {
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, []), doc('C', TABELA_ATE_10, []))).toEqual({ decisao: 'equivalente' })
  })
})

describe('vigência Santander — janela contida com trecho comum igual', () => {
  it('candidato cobre MAIS dias e o trecho comum é igual → estende (candidato passa a vigente)', () => {
    const maior = [...BASE, dia('2026-03-12', ['x']), dia('2026-03-31', ['y', 'z'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, BASE), doc('C', TABELA_ATE_31, maior))).toEqual({ decisao: 'estende' })
  })
  it('candidato cobre MENOS dias e o trecho comum é igual → contido (vigente existente permanece)', () => {
    const maior = [...BASE, dia('2026-03-12', ['x'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, maior), doc('C', TABELA_ATE_10, BASE))).toEqual({ decisao: 'contido' })
  })
  it('lançamentos só na parte estendida não contam como divergência', () => {
    const maior = [...BASE, dia('2026-03-31', ['so-no-fim'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, BASE), doc('C', TABELA_ATE_31, maior)).decisao).toBe('estende')
  })
})

describe('vigência Santander — divergência exige resolução (conflito explícito)', () => {
  it('um dia do trecho comum com conteúdo diferente → conflito dia-divergente, com evidência só de data e indicadores', () => {
    const alterado = [BASE[0]!, dia('2026-03-05', ['b', 'OUTRO']), BASE[2]!]
    const r = decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, alterado))
    expect(r).toEqual({
      decisao: 'conflito',
      motivo: 'dia-divergente',
      evidencia: [{ data: '2026-03-05', quantidadeIgual: true, liquidoIgual: true, conteudoIgual: false }]
    })
    expect(JSON.stringify(r)).not.toContain('OUTRO') // nunca o conteúdo
  })
  it('dia presente num e ausente no outro (dentro da janela comum) → conflito', () => {
    const semDia = [BASE[0]!, BASE[2]!]
    const r = decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, semDia))
    expect(r).toMatchObject({ decisao: 'conflito', motivo: 'dia-divergente' })
    if (r.decisao === 'conflito') expect(r.evidencia[0]).toMatchObject({ data: '2026-03-05', quantidadeIgual: false })
  })
  it('divergência no trecho comum de um candidato que estenderia → conflito (nunca estende)', () => {
    const maior = [dia('2026-03-02', ['DIFERENTE']), BASE[1]!, BASE[2]!, dia('2026-03-31', ['y'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, BASE), doc('C', TABELA_ATE_31, maior)).decisao).toBe('conflito')
  })
  it('mesmos lançamentos mas dias da tabela diferentes no trecho comum → conflito tabela-divergente', () => {
    const tabelaOutra = ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-06', '2026-03-09', '2026-03-10', '2026-03-31']
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', tabelaOutra, BASE))).toMatchObject({ decisao: 'conflito', motivo: 'tabela-divergente' })
  })
  it('movimento depois do último dia da própria tabela contradiz a cobertura → conflito movimento-alem-da-tabela', () => {
    const alem = [...BASE, dia('2026-03-20', ['fora'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, alem), doc('C', TABELA_ATE_31, BASE))).toMatchObject({ decisao: 'conflito', motivo: 'movimento-alem-da-tabela' })
  })
})

describe('vigência Santander — créditos repetidos legítimos são preservados', () => {
  const DOIS_IGUAIS = [dia('2026-03-02', ['credito-x', 'credito-x'])]
  it('dois créditos iguais no mesmo dia nos DOIS extratos → equivalente (nenhuma deduplicação dentro do documento)', () => {
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, DOIS_IGUAIS), doc('C', TABELA_ATE_10, DOIS_IGUAIS)).decisao).toBe('equivalente')
  })
  it('dois no vigente e um no candidato → conflito (nunca "é o mesmo crédito")', () => {
    const r = decidirVigenciaSantander(doc('E', TABELA_ATE_10, DOIS_IGUAIS), doc('C', TABELA_ATE_10, [dia('2026-03-02', ['credito-x'])]))
    expect(r).toMatchObject({ decisao: 'conflito', motivo: 'dia-divergente' })
    if (r.decisao === 'conflito') expect(r.evidencia[0]).toMatchObject({ quantidadeIgual: false })
  })
})

describe('vigência Santander — o que as evidências do PDF não resolvem fica em conflito', () => {
  it('sem tabela de saldos em um dos lados → cobertura indeterminada, mesmo com conteúdo igual', () => {
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', [], BASE))).toMatchObject({ decisao: 'conflito', motivo: 'cobertura-indeterminada' })
    expect(decidirVigenciaSantander(doc('E', [], BASE), doc('C', TABELA_ATE_31, BASE))).toMatchObject({ decisao: 'conflito', motivo: 'cobertura-indeterminada' })
  })
  it('sem tabela nos dois: só conteúdo TOTALMENTE igual é equivalente; qualquer diferença é conflito', () => {
    expect(decidirVigenciaSantander(doc('E', [], BASE), doc('C', [], BASE)).decisao).toBe('equivalente')
    expect(decidirVigenciaSantander(doc('E', [], BASE), doc('C', [], [BASE[0]!])).decisao).toBe('conflito')
  })
  it('escopo sem resumo por dia (gravado antes dele existir) → não avaliável, nunca decidido', () => {
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE, false), doc('C', TABELA_ATE_31, BASE))).toEqual({ decisao: 'nao-avaliavel', motivo: 'resumo-indisponivel' })
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, BASE, false)).decisao).toBe('nao-avaliavel')
  })
})

describe('vigência Santander — propriedades', () => {
  it('simetria: se A estende E, então E está contido em A', () => {
    const maior = [...BASE, dia('2026-03-31', ['y'])]
    expect(decidirVigenciaSantander(doc('E', TABELA_ATE_10, BASE), doc('A', TABELA_ATE_31, maior)).decisao).toBe('estende')
    expect(decidirVigenciaSantander(doc('A', TABELA_ATE_31, maior), doc('E', TABELA_ATE_10, BASE)).decisao).toBe('contido')
  })
  it('a regra não depende dos identificadores dos documentos (nem de "qual é mais recente")', () => {
    const a = decidirVigenciaSantander(doc('zzz', TABELA_ATE_31, BASE), doc('aaa', TABELA_ATE_31, BASE))
    const b = decidirVigenciaSantander(doc('aaa', TABELA_ATE_31, BASE), doc('zzz', TABELA_ATE_31, BASE))
    expect(a).toEqual(b)
  })
})

function permutacoes<T>(lista: readonly T[]): T[][] {
  if (lista.length <= 1) return [[...lista]]
  return lista.flatMap((x, i) => permutacoes([...lista.slice(0, i), ...lista.slice(i + 1)]).map((resto) => [x, ...resto]))
}
const resumoDe = (m: ReturnType<typeof decidirGrupoVigenciaSantander>) =>
  JSON.stringify([...m.entries()].sort(([a], [b]) => a.localeCompare(b)))

describe('vigência Santander — decisão de GRUPO independe da ordem', () => {
  const MAIOR = [...BASE, dia('2026-03-12', ['x'])]
  const MAXIMO = [...MAIOR, dia('2026-03-31', ['y'])]

  it('cadeia A ⊂ B ⊂ C: em QUALQUER ordem, C é o único vigente e A e B ficam contidos', () => {
    const docs = [doc('A', TABELA_ATE_10, BASE), doc('B', ['2026-03-02', '2026-03-03', '2026-03-04', '2026-03-05', '2026-03-06', '2026-03-09', '2026-03-10', '2026-03-11', '2026-03-12'], MAIOR), doc('C', TABELA_ATE_31, MAXIMO)]
    const referencia = decidirGrupoVigenciaSantander(docs, null)
    expect(referencia.get('C')).toMatchObject({ estado: 'vigente' })
    expect(referencia.get('A')).toMatchObject({ estado: 'contido', relacionadoId: 'C' })
    expect(referencia.get('B')).toMatchObject({ estado: 'contido', relacionadoId: 'C' })
    for (const p of permutacoes(docs)) expect(resumoDe(decidirGrupoVigenciaSantander(p, null))).toBe(resumoDe(referencia))
  })

  it('divergência A,B ok e C diverge: os TRÊS ficam em conflito e o grupo fica SEM vigente — em qualquer ordem (A,B,C ≠ C,A,B evitado)', () => {
    const c = [BASE[0]!, dia('2026-03-03', ['b', 'OUTRO']), BASE[2]!]
    const docs = [doc('A', TABELA_ATE_31, BASE), doc('B', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, c)]
    const referencia = decidirGrupoVigenciaSantander(docs, 'A')
    expect([...referencia.values()].map((d) => d.estado)).toEqual(['conflito', 'conflito', 'conflito'])
    expect(referencia.get('A')).toMatchObject({ relacionadoId: 'C', parceirosEmConflito: ['C'], motivo: 'dia-divergente' })
    expect(referencia.get('C')).toMatchObject({ relacionadoId: 'A', parceirosEmConflito: ['A', 'B'] })
    for (const vigenteAtual of [null, 'A', 'C']) {
      for (const p of permutacoes(docs)) expect(resumoDe(decidirGrupoVigenciaSantander(p, vigenteAtual))).toBe(resumoDe(referencia))
    }
    expect(JSON.stringify(referencia.get('C'))).not.toContain('OUTRO')
  })

  it('documento menor, consistente com os dois lados de um conflito além da sua janela: fica contido (nunca vigente parcial)', () => {
    const a = [...BASE, dia('2026-03-31', ['fim-1'])]
    const b = [...BASE, dia('2026-03-31', ['fim-2'])]
    const docs = [doc('A', TABELA_ATE_31, a), doc('B', TABELA_ATE_31, b), doc('X', TABELA_ATE_10, BASE)]
    const r = decidirGrupoVigenciaSantander(docs, null)
    expect(r.get('A')?.estado).toBe('conflito')
    expect(r.get('B')?.estado).toBe('conflito')
    expect(r.get('X')).toMatchObject({ estado: 'contido', motivo: 'contido-em-grupo-com-conflito' })
    for (const p of permutacoes(docs)) expect(resumoDe(decidirGrupoVigenciaSantander(p, null))).toBe(resumoDe(r))
  })

  it('equivalentes: sem vigente atual, o de menor id (independe da ordem); com vigente atual na classe, ele permanece (estabilidade)', () => {
    const docs = [doc('B', TABELA_ATE_31, BASE), doc('A', TABELA_ATE_31, BASE), doc('C', TABELA_ATE_31, BASE)]
    for (const p of permutacoes(docs)) {
      const r = decidirGrupoVigenciaSantander(p, null)
      expect(r.get('A')?.estado).toBe('vigente')
      expect(r.get('B')?.estado).toBe('equivalente')
      expect(r.get('C')).toMatchObject({ estado: 'equivalente', relacionadoId: 'A' })
    }
    expect(decidirGrupoVigenciaSantander(docs, 'C').get('C')?.estado).toBe('vigente')
  })

  it('um único documento: vigente; grupo vazio: nada', () => {
    expect(decidirGrupoVigenciaSantander([doc('A', TABELA_ATE_10, BASE)], null).get('A')).toMatchObject({ estado: 'vigente', motivo: 'primeiro-da-conta-no-mes' })
    expect(decidirGrupoVigenciaSantander([], null).size).toBe(0)
  })

  it('sem tabela em alguns: conflito de cobertura para todos os pares envolvidos; ordem irrelevante', () => {
    const docs = [doc('A', TABELA_ATE_31, BASE), doc('B', [], BASE)]
    const r = decidirGrupoVigenciaSantander(docs, null)
    expect([...r.values()].map((d) => d.estado)).toEqual(['conflito', 'conflito'])
    expect(resumoDe(decidirGrupoVigenciaSantander([...docs].reverse(), 'A'))).toBe(resumoDe(r))
  })
})
