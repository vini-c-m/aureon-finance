import { describe, expect, it } from 'vitest'
import {
  calcularReferenciaPatrimonio,
  calcularResumoFonte,
  origemDeOrigemTipo,
  origemTipoSemDataDeReferencia,
  type PosicaoParaResumo
} from '../../../app/domain/resumo-carteira.js'

describe('resumo-carteira — origemDeOrigemTipo (agrupamento por formato, nunca instituição comprovada)', () => {
  it('agrupa as três capacidades BTG sob a mesma origem', () => {
    expect(origemDeOrigemTipo('posicao-btg')).toBe('BTG')
    expect(origemDeOrigemTipo('posicao-btg-renda-fixa')).toBe('BTG')
    expect(origemDeOrigemTipo('posicao-btg-fundos')).toBe('BTG')
  })

  it('XP e Ativos ficam em origens próprias', () => {
    expect(origemDeOrigemTipo('posicao-xp')).toBe('XP')
    expect(origemDeOrigemTipo('posicao-ativos')).toBe('Ativos')
  })

  it('origemTipo desconhecido (ex.: Transacao/Receita) nunca é uma origem patrimonial', () => {
    expect(origemDeOrigemTipo('transacao')).toBeNull()
    expect(origemDeOrigemTipo('receita-btg')).toBeNull()
    expect(origemDeOrigemTipo('lancamento-c6')).toBeNull()
  })
})

describe('resumo-carteira — origemTipoSemDataDeReferencia', () => {
  it('BTG Ações, BTG Renda Fixa e Ativos nunca têm data por posição', () => {
    expect(origemTipoSemDataDeReferencia('posicao-btg')).toBe(true)
    expect(origemTipoSemDataDeReferencia('posicao-btg-renda-fixa')).toBe(true)
    expect(origemTipoSemDataDeReferencia('posicao-ativos')).toBe(true)
  })

  it('XP e BTG Fundos têm data-base real por posição', () => {
    expect(origemTipoSemDataDeReferencia('posicao-xp')).toBe(false)
    expect(origemTipoSemDataDeReferencia('posicao-btg-fundos')).toBe(false)
  })
})

describe('resumo-carteira — calcularResumoFonte (sempre dentro de UMA fonte, nunca cruza)', () => {
  const POSICOES: PosicaoParaResumo[] = [
    { id: 1, ativo: 'AAAA3', codigoAtivo: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', saldoBrutoTexto: '1000.00', semDataDeReferencia: true, documentoFisicoId: 'doc-1' },
    { id: 2, ativo: 'BBBB4', codigoAtivo: 'BBBB4', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', saldoBrutoTexto: '500.00', semDataDeReferencia: true, documentoFisicoId: 'doc-1' },
    { id: 3, ativo: 'CCCC11', codigoAtivo: null, categoria: null, subcategoria: null, saldoBrutoTexto: '300.00', semDataDeReferencia: true, documentoFisicoId: 'doc-1' }
  ]

  it('sem posições: ausência declarada explicitamente, nunca total R$0,00 fabricado', () => {
    const resumo = calcularResumoFonte('BTG', [])
    expect(resumo).toEqual({
      origem: 'BTG',
      temCobertura: false,
      totalCentavos: null,
      quantidadePosicoes: 0,
      quantidadeSemClassificacao: 0,
      composicaoPorCategoria: [],
      composicaoPorAtivo: [],
      ambiguidadeTemporal: false,
      sobreposicaoDocumental: false,
      snapshotsRepetidos: false
    })
  })

  it('total é exatamente a soma em centavos das posições desta fonte', () => {
    const resumo = calcularResumoFonte('BTG', POSICOES)
    expect(resumo.temCobertura).toBe(true)
    expect(resumo.totalCentavos).toBe(180000) // 1000+500+300 = 1800.00
    expect(resumo.quantidadePosicoes).toBe(3)
  })

  it('"Sem classificação identificada" (categoria null) participa do total e do agregado — nunca omitido', () => {
    const resumo = calcularResumoFonte('BTG', POSICOES)
    expect(resumo.quantidadeSemClassificacao).toBe(1)
    const semClassificacao = resumo.composicaoPorCategoria.find((c) => c.categoria === null)
    expect(semClassificacao).toBeDefined()
    expect(semClassificacao!.centavos).toBe(30000)
    expect(semClassificacao!.percentualDentroDaFonte).toBeCloseTo((30000 / 180000) * 100, 5)
  })

  it('composição por categoria agrupa por (categoria, subcategoria) e ordena por valor decrescente', () => {
    const resumo = calcularResumoFonte('BTG', POSICOES)
    expect(resumo.composicaoPorCategoria).toHaveLength(2) // {Renda Variável, Ações Brasil} + {null, null}
    expect(resumo.composicaoPorCategoria[0]).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil', centavos: 150000, quantidade: 2 })
  })

  it('composição por ativo NUNCA agrupa por nome — cada posição observada permanece sua própria linha (nunca soma Titulares silenciosamente)', () => {
    const duasPosicoesMesmoAtivo: PosicaoParaResumo[] = [
      { id: 10, ativo: 'AAAA3', codigoAtivo: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', saldoBrutoTexto: '100.00', semDataDeReferencia: true, documentoFisicoId: 'doc-1' },
      { id: 11, ativo: 'AAAA3', codigoAtivo: 'AAAA3', categoria: 'Renda Variável', subcategoria: 'Ações Brasil', saldoBrutoTexto: '200.00', semDataDeReferencia: true, documentoFisicoId: 'doc-1' }
    ]
    const resumo = calcularResumoFonte('BTG', duasPosicoesMesmoAtivo)
    expect(resumo.composicaoPorAtivo).toHaveLength(2)
    expect(resumo.composicaoPorAtivo.map((a) => a.id).sort()).toEqual([10, 11])
    // Mas a composição POR CATEGORIA soma as duas normalmente (mesmo bucket, sem risco de titular).
    expect(resumo.composicaoPorCategoria).toHaveLength(1)
    expect(resumo.composicaoPorCategoria[0]!.centavos).toBe(30000)
  })

  it('percentuais por ativo somam 100% dentro da fonte (nunca do patrimônio total consolidado)', () => {
    const resumo = calcularResumoFonte('Ativos', POSICOES)
    const somaPercentuais = resumo.composicaoPorAtivo.reduce((s, a) => s + a.percentualDentroDaFonte, 0)
    expect(somaPercentuais).toBeCloseTo(100, 5)
  })

  it('composição por ativo ordena por valor decrescente', () => {
    const resumo = calcularResumoFonte('BTG', POSICOES)
    expect(resumo.composicaoPorAtivo.map((a) => a.ativo)).toEqual(['AAAA3', 'BBBB4', 'CCCC11'])
  })

  it('determinístico: duas chamadas com o mesmo insumo produzem exatamente o mesmo resultado', () => {
    const a = calcularResumoFonte('XP', POSICOES)
    const b = calcularResumoFonte('XP', POSICOES)
    expect(a).toEqual(b)
  })

  it('rótulo de origem é preservado exatamente como recebido, nunca reinterpretado', () => {
    expect(calcularResumoFonte('XP', POSICOES).origem).toBe('XP')
    expect(calcularResumoFonte('Ativos', POSICOES).origem).toBe('Ativos')
  })
})

describe('resumo-carteira — BTG: a mesma posição em dois documentos (regra compartilhada com a Evolução)', () => {
  const btg = (o: { id: number; doc: string; saldo: string; conta?: string | null; ativo?: string; dataBase?: string | null }): PosicaoParaResumo => ({
    id: o.id,
    ativo: o.ativo ?? 'Fundo Alfa',
    codigoAtivo: null,
    categoria: 'Renda Fixa',
    subcategoria: 'Pós-fixado',
    saldoBrutoTexto: o.saldo,
    semDataDeReferencia: false,
    documentoFisicoId: o.doc,
    contaId: o.conta === undefined ? 'conta-a' : o.conta,
    identidadeAtivo: (o.ativo ?? 'Fundo Alfa').toLowerCase(),
    dataBase: o.dataBase === undefined ? '2026-03-31' : o.dataBase
  })

  it('mesma conta, mesmo fundo e data-base com R$ 1.015 e R$ 1.016: sem subtotal, sem composição, sem percentual; R$ 2.031 nunca aparece', () => {
    const r = calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '1015.00' }), btg({ id: 2, doc: 'e2', saldo: '1016.00' })])
    expect(r).toMatchObject({ origem: 'BTG', temCobertura: true, totalCentavos: null, sobreposicaoDocumental: true, quantidadePosicoes: 2, composicaoPorCategoria: [], composicaoPorAtivo: [] })
    expect(JSON.stringify(r)).not.toMatch(/203100|2031/)
  })

  it('conta desconhecida em qualquer dos documentos: comportamento conservador (sobreposição)', () => {
    expect(calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '1015.00', conta: null }), btg({ id: 2, doc: 'e2', saldo: '1016.00', conta: null })]).sobreposicaoDocumental).toBe(true)
    expect(calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '1015.00' }), btg({ id: 2, doc: 'e2', saldo: '1016.00', conta: null })]).totalCentavos).toBeNull()
  })

  it('contas comprovadamente DIFERENTES com o mesmo fundo e data-base: carteiras distintas, somam normalmente', () => {
    const r = calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '1015.00', conta: 'conta-a' }), btg({ id: 2, doc: 'e2', saldo: '1016.00', conta: 'conta-b' })])
    expect(r).toMatchObject({ totalCentavos: 203100, sobreposicaoDocumental: false, quantidadePosicoes: 2 })
    expect(r.composicaoPorCategoria[0]!.percentualDentroDaFonte).toBe(100)
  })

  it('fundos diferentes ou datas-base diferentes, ou duas linhas do mesmo documento, não são sobreposição', () => {
    expect(calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '10.00', ativo: 'Fundo A' }), btg({ id: 2, doc: 'e2', saldo: '20.00', ativo: 'Fundo B' })]).totalCentavos).toBe(3000)
    expect(calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '10.00', dataBase: '2026-03-15' }), btg({ id: 2, doc: 'e2', saldo: '20.00', dataBase: '2026-03-31' })]).totalCentavos).toBe(3000)
    expect(calcularResumoFonte('BTG', [btg({ id: 1, doc: 'e1', saldo: '10.00' }), btg({ id: 2, doc: 'e1', saldo: '10.00' })]).totalCentavos).toBe(2000)
  })

  it('a regra vale só para BTG: XP e Ativos mantêm o comportamento anterior', () => {
    const duas = [btg({ id: 1, doc: 'e1', saldo: '10.00' }), btg({ id: 2, doc: 'e2', saldo: '20.00' })]
    expect(calcularResumoFonte('XP', duas)).toMatchObject({ totalCentavos: 3000, sobreposicaoDocumental: false })
    // Ativos mudou DE PROPÓSITO — dois snapshots datados sem titular comprovado não podem ser provados distintos, então não são somados.
    expect(calcularResumoFonte('Ativos', duas)).toMatchObject({ totalCentavos: null, sobreposicaoDocumental: false, snapshotsRepetidos: true, composicaoPorAtivo: [] })
  })

  it('Ativos: dois snapshots datados de titulares DISTINTOS somam; do MESMO titular não somam; undated segue a regra de ambiguidade temporal', () => {
    const ativos = (o: { id: number; doc: string; saldo: string; titular?: string | null; semData?: boolean }): PosicaoParaResumo => ({ ...btg({ id: o.id, doc: o.doc, saldo: o.saldo }), semDataDeReferencia: o.semData ?? false, titular: o.titular ?? null })
    expect(calcularResumoFonte('Ativos', [ativos({ id: 1, doc: 'r', saldo: '10.00', titular: 'A' }), ativos({ id: 2, doc: 't', saldo: '20.00', titular: 'B' })])).toMatchObject({ totalCentavos: 3000, snapshotsRepetidos: false })
    expect(calcularResumoFonte('Ativos', [ativos({ id: 1, doc: 'r1', saldo: '10.00', titular: 'A' }), ativos({ id: 2, doc: 'r2', saldo: '10.00', titular: 'A' })])).toMatchObject({ totalCentavos: null, snapshotsRepetidos: true })
    expect(calcularResumoFonte('Ativos', [ativos({ id: 1, doc: 'r1', saldo: '10.00', titular: 'A' }), ativos({ id: 2, doc: 'r1', saldo: '5.00', titular: 'A' })])).toMatchObject({ totalCentavos: 1500, snapshotsRepetidos: false })
    expect(calcularResumoFonte('Ativos', [ativos({ id: 1, doc: 'r1', saldo: '10.00', semData: true }), ativos({ id: 2, doc: 'r2', saldo: '10.00', semData: true })])).toMatchObject({ ambiguidadeTemporal: true, snapshotsRepetidos: false })
  })
})

describe('Referência temporal do patrimônio informado', () => {
  const ativo = (id: string, titular: string | null, ano: number | null, mes: number | null) => ({ documentoFisicoId: id, titular, periodoAno: ano, periodoMes: mes, semDataDeReferencia: ano === null })
  const fev = { ano: 2026, mes: 2 }

  it('todas as Ativos incluídas têm o mês pedido: referência = mês do documento, com a origem e os titulares', () => {
    const r = calcularReferenciaPatrimonio([ativo('a', 'Titular B', 2026, 2), ativo('a', 'Titular B', 2026, 2), ativo('b', 'Titular A', 2026, 2)], fev, new Map([['a', 'identificada-pelo-xp'], ['b', 'identificada-pelo-xp']]))
    expect(r).toEqual({ tipo: 'mes-do-documento', periodo: fev, origem: 'identificada-pelo-xp', titulares: ['Titular A', 'Titular B'] })
  })
  it('origem: tudo pela pessoa → "declarada-por-voce"; mistura → "misto"; documento sem origem conhecida conta como pessoa', () => {
    expect(calcularReferenciaPatrimonio([ativo('a', 'T', 2026, 2)], fev, new Map([['a', 'pessoa']]))).toMatchObject({ origem: 'declarada-por-voce' })
    expect(calcularReferenciaPatrimonio([ativo('a', 'T', 2026, 2), ativo('b', 'U', 2026, 2)], fev, new Map([['a', 'identificada-pelo-xp'], ['b', 'pessoa']]))).toMatchObject({ origem: 'misto' })
    expect(calcularReferenciaPatrimonio([ativo('a', 'T', 2026, 2)], fev, new Map())).toMatchObject({ origem: 'declarada-por-voce' })
  })
  it('qualquer posição sem mês resolvido, de outro mês ou nenhuma posição: "sem-data" (o texto antigo continua verdadeiro)', () => {
    expect(calcularReferenciaPatrimonio([ativo('a', 'T', 2026, 2), ativo('b', 'U', null, null)], fev, new Map())).toEqual({ tipo: 'sem-data' })
    expect(calcularReferenciaPatrimonio([ativo('a', 'T', 2026, 2), ativo('b', 'U', 2026, 3)], fev, new Map())).toEqual({ tipo: 'sem-data' })
    expect(calcularReferenciaPatrimonio([], fev, new Map())).toEqual({ tipo: 'sem-data' })
  })
  it('titular ausente não entra na lista (nunca inventado)', () => {
    expect(calcularReferenciaPatrimonio([ativo('a', null, 2026, 2), ativo('b', 'U', 2026, 2)], fev, new Map())).toMatchObject({ titulares: ['U'] })
  })
})

describe('Grafias equivalentes viram UMA fatia na composição, com o mesmo total', () => {
  const p = (id: number, sub: string, valor: string): PosicaoParaResumo => ({ id, ativo: `A${id}`, codigoAtivo: null, categoria: 'Renda Fixa', subcategoria: sub, saldoBrutoTexto: valor, semDataDeReferencia: true, documentoFisicoId: 'doc-1' })
  it('Pós-Fixada e Pós-fixada somam numó (a grafia mais usada), e o total da fonte não muda', () => {
    const r = calcularResumoFonte('Ativos', [p(1, 'Pós-Fixada', '100.00'), p(2, 'Pós-Fixada', '50.00'), p(3, 'Pós-fixada', '25.00'), p(4, 'Pré-Fixada', '10.00')])
    expect(r.totalCentavos).toBe(18500)
    expect(r.composicaoPorCategoria.map((c) => [c.subcategoria, c.centavos, c.quantidade])).toEqual([['Pós-Fixada', 17500, 3], ['Pré-Fixada', 1000, 1]])
    expect(r.composicaoPorCategoria.reduce((s, c) => s + c.centavos, 0)).toBe(r.totalCentavos)
  })
})
