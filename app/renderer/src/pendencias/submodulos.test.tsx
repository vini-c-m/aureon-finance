import { describe, expect, it } from 'vitest'
import { DOMINIO_DA_FONTE, NIVEL_DA_FONTE, comporDecisoes, type FonteDecisao } from '../home/useDecisoesPendentes'
import {
  FILTROS_PADRAO, NATUREZA_DA_FONTE, ORDEM_NA_TELA, SECOES_FORA_DA_CONTAGEM, SUBMODULO_DA_FONTE, cartoesSemMes, mesesDisponiveis, montarCartoes, passaFiltros, totaisPor, totalDe
} from './submodulos'

const FONTES = Object.keys(DOMINIO_DA_FONTE) as FonteDecisao[]
const base = {
  resumo: { prontas: 0, necessitaDecisao: 0, grupos: [], itensProntos: [] } as never,
  itensErro: false,
  vigencia: { estado: 'ok', grupos: [], filtroAtivo: false, santanderIndeterminado: false } as never,
  btg: undefined,
  faturas: { estado: 'ok', grupos: [], semResolucao: [], correspondenciasOcr: [], filtroAtivo: false, itauIndeterminado: false } as never,
  faturaC6: { estado: 'ok', pendentes: [], decisoesAtivas: [] } as never,
  ocr: undefined,
  ocrInterrompido: undefined,
  revisaoSantander: undefined,
  rendaPendenteQualificacao: undefined,
  ativosSemClassificacao: undefined,
  fluxosContaBtg: undefined,
  revisaoLote: undefined,
  competencias: [] as never,
  revisaoSantanderAberta: false
}
const comTodas = (o: Partial<typeof base> = {}) => {
  const e = { ...base, ...o }
  const todas = comporDecisoes({ itens: e.itensErro ? 'erro' : e.resumo, santander: e.vigencia, itau: e.faturas, c6: e.faturaC6, ocr: e.ocr, ocrInterrompido: e.ocrInterrompido, competencias: e.competencias, btg: e.btg, revisaoSantander: e.revisaoSantander, rendaPendenteQualificacao: e.rendaPendenteQualificacao, ativosSemClassificacao: e.ativosSemClassificacao, fluxosContaBtg: e.fluxosContaBtg, revisaoLote: e.revisaoLote })
  return { ...e, todas }
}

describe('mapas de apresentação', () => {
  it('toda fonte de decisão tem submódulo e natureza (nada fica sem dono)', () => {
    for (const f of FONTES) {
      expect(SUBMODULO_DA_FONTE[f]).toBeDefined()
      expect(NATUREZA_DA_FONTE[f]).toBeDefined()
      expect(ORDEM_NA_TELA).toContain(f)
    }
    for (const s of SECOES_FORA_DA_CONTAGEM) expect(ORDEM_NA_TELA).toContain(s)
  })

  it('Versão, duplicidade, leitura e mês dos documentos ficam em Documentos e Revisões', () => {
    for (const f of ['btg', 'santander', 'itau', 'c6', 'ocr', 'ocrConferir', 'ocrInterrompido', 'revisaoSantander', 'competencia'] as FonteDecisao[]) expect(SUBMODULO_DA_FONTE[f]).toBe('documentos')
    expect(DOMINIO_DA_FONTE.competencia).toBe('patrimonio')
    expect(DOMINIO_DA_FONTE.itau).toBe('despesas')
  })

  it('os eixos existentes (domínio e nível) NÃO foram alterados pela Central', () => {
    expect(NIVEL_DA_FONTE.pixTedMaterial).toBe('precisa-de-voce')
    expect(NIVEL_DA_FONTE.ativosSemClassificacao).toBe('para-conferir')
    expect(DOMINIO_DA_FONTE.itens).toBe('patrimonio')
    expect(DOMINIO_DA_FONTE.pixTedMaterial).toBe('despesas')
  })
})

describe('montarCartoes', () => {
  it('as quatro seções fora da contagem estão SEMPRE presentes, sem número', () => {
    const c = montarCartoes(comTodas())
    const fora = c.filter((x) => x.foraDaContagem)
    expect(fora.map((x) => x.id).sort()).toEqual([...SECOES_FORA_DA_CONTAGEM].sort())
    for (const x of fora) expect(x.quantidade).toBeNull()
  })

  it('um cartão por decisão aberta, com a contagem oficial', () => {
    const c = montarCartoes(comTodas({ faturaC6: { estado: 'ok', pendentes: [{}, {}], decisoesAtivas: [] } as never }))
    const c6 = c.filter((x) => x.id === 'c6')
    expect(c6).toHaveLength(1)
    expect(c6[0]).toMatchObject({ quantidade: 2, nivel: 'precisa-de-voce', submodulo: 'documentos', dominio: 'despesas', estado: 'aberta' })
  })

  it('a soma por submódulo bate com o total oficial (nunca recontada)', () => {
    const e = comTodas({ faturaC6: { estado: 'ok', pendentes: [{}], decisoesAtivas: [] } as never, rendaPendenteQualificacao: { estado: 'ok', pendentes: [{}, {}] } as never })
    const por = totaisPor(e.todas.decisoes, (f) => SUBMODULO_DA_FONTE[f])
    const soma = Object.values(por).reduce((s, t) => s + t.precisa, 0)
    const somaC = Object.values(por).reduce((s, t) => s + t.conferir, 0)
    expect(soma).toBe(e.todas.total)
    expect(somaC).toBe(e.todas.paraConferir)
    expect(totalDe(undefined)).toEqual({ precisa: 0, conferir: 0 })
  })

  it('fonte com erro vira cartão "não lida" (a pendência não some) e a contagem segue incompleta', () => {
    const e = comTodas({ faturaC6: { estado: 'erro' } as never })
    const c = montarCartoes(e).find((x) => x.id === 'c6')
    expect(c).toMatchObject({ estado: 'erro', quantidade: null })
    expect(e.todas.incompleto).toBe(true)
  })

  it('decisão só registrada vira cartão "registrada" sem número', () => {
    const grupo = { grupo: 'g', ano: 2026, mes: 1, estado: 'decidido', impressao: 'i', extratos: [], diasDivergentes: [], totalDiasDivergentes: 0, decisaoAtiva: null }
    const e = comTodas({ vigencia: { estado: 'ok', grupos: [grupo], filtroAtivo: false, santanderIndeterminado: false } as never })
    expect(montarCartoes(e).find((x) => x.id === 'santander')).toMatchObject({ estado: 'registrada', quantidade: null, meses: ['2026-01'] })
    expect(e.todas.total).toBe(0)
  })

  it('a ordem é a da lista completa (prioridades preservadas)', () => {
    const e = comTodas({ resumo: { prontas: 0, necessitaDecisao: 1, grupos: [], itensProntos: [] } as never, faturaC6: { estado: 'ok', pendentes: [{}], decisoesAtivas: [] } as never })
    const ids = montarCartoes(e).map((x) => x.id)
    expect(ids.indexOf('itens')).toBeLessThan(ids.indexOf('c6'))
    expect(ids.indexOf('c6')).toBeLessThan(ids.indexOf('conciliacaoCartao'))
  })
})

describe('filtros', () => {
  const grupo = (mes: number) => ({ grupo: `g${mes}`, ano: 2026, mes, estado: 'em-conflito', impressao: 'i', extratos: [], diasDivergentes: [], totalDiasDivergentes: 0, decisaoAtiva: null })
  const e = comTodas({ vigencia: { estado: 'ok', grupos: [grupo(1), grupo(3)], filtroAtivo: false, santanderIndeterminado: false } as never, faturaC6: { estado: 'ok', pendentes: [{}], decisoesAtivas: [] } as never })
  const cartoes = montarCartoes(e)

  it('meses só vêm de fontes que expõem mês', () => {
    expect(mesesDisponiveis(cartoes)).toEqual(['2026-03', '2026-01'])
  })

  it('o filtro de mês deixa de fora quem não informa mês, e a tela sabe quantos', () => {
    const f = { ...FILTROS_PADRAO, mes: '2026-03' }
    const vis = cartoes.filter((c) => passaFiltros(c, f))
    expect(vis.map((c) => c.id)).toEqual(['santander'])
    expect(cartoesSemMes(cartoes, f)).toBeGreaterThan(0)
  })

  it('módulo usa o mesmo domínio das gavetas; situação separa precisa, conferir e registradas', () => {
    const despesas = cartoes.filter((c) => passaFiltros(c, { ...FILTROS_PADRAO, modulo: 'patrimonio' }))
    expect(despesas.every((c) => c.dominio === 'patrimonio')).toBe(true)
    const precisa = cartoes.filter((c) => passaFiltros(c, { ...FILTROS_PADRAO, situacao: 'precisa' }))
    expect(precisa.every((c) => c.nivel === 'precisa-de-voce')).toBe(true)
    expect(cartoes.filter((c) => passaFiltros(c, { ...FILTROS_PADRAO, situacao: 'registradas' }))).toHaveLength(0)
  })
})

describe('Versão já escolhida continua alcançável', () => {
  it('sem pendência aberta, há um cartão "registrada" para trocar ou desfazer; sem versões, nenhum', () => {
    const decidido = { estado: 'ok', abertos: [], decididos: [{ tipo: 'xp', chave: 'k', automatico: true, escolhido: 'a', documentos: [], meses: [] }] } as never
    const cartao = montarCartoes({ ...comTodas(), versoesDocumento: decidido }).find((c) => c.id === 'versoesDocumento')
    expect(cartao).toMatchObject({ estado: 'registrada', quantidade: null, submodulo: 'documentos' })
    const vazio = { estado: 'ok', abertos: [], decididos: [] } as never
    expect(montarCartoes({ ...comTodas(), versoesDocumento: vazio }).some((c) => c.id === 'versoesDocumento')).toBe(false)
  })
})
