import { describe, expect, it } from 'vitest'
import { chaveDaSerie, parearOpcoes, type OpcaoAtivos, type OpcaoBtg } from '../../../app/domain/conferencia-opcoes-btg.js'
import { consolidarProvas } from '../../../app/domain/prova-documental-classificacao.js'

const ativos = (o: Partial<OpcaoAtivos> = {}): OpcaoAtivos => ({ id: 1, titular: 'A', ano: 2026, mes: 3, codigo: 'XXXXM300 (vendido)', tipo: 'PUT', quantidade: -100, operacao: 'Vendido', valorCentavos: -4000, ...o })
const btg = (o: Partial<OpcaoBtg> = {}): OpcaoBtg => ({ id: 10, titular: 'A', ano: 2026, mes: 3, codigo: 'XXXXM300', tipo: 'Put', posicao: 'vendida', quantidade: -100, valorMercadoCentavos: -3500, ...o })

describe('parearOpcoes — par só com titular, mês, código, tipo, posição e quantidade concordando', () => {
  it('pareia e informa a diferença de valor (Ativos − BTG) sem tratá-la como erro', () => {
    const r = parearOpcoes([ativos()], [btg()])
    expect(r.pares).toEqual([{ ativosId: 1, btgId: 10, diferencaValorCentavos: -500 }])
    expect(r.ativosSemPar).toEqual([])
    expect(r.btgSemPar).toEqual([])
  })

  it('o sufixo " (vendido)" da planilha não impede o par, mas código parecido NUNCA pareia', () => {
    expect(chaveDaSerie('XXXXM300 (vendido)')).toBe('XXXXM300')
    const r = parearOpcoes([ativos({ codigo: 'XXXXM301' })], [btg()])
    expect(r.pares).toHaveLength(0)
    expect(r.ativosSemPar).toEqual([{ id: 1, motivo: 'codigo-ausente-no-btg-do-mes' }])
    expect(r.btgSemPar).toEqual([{ id: 10, motivo: 'codigo-ausente-nos-ativos-do-mes' }])
  })

  it('mesmo código com tipo, posição ou quantidade diferentes é divergência qualitativa e não pareia', () => {
    expect(parearOpcoes([ativos({ tipo: 'CALL' })], [btg()]).divergenciasQualitativas).toEqual([{ ativosId: 1, btgId: 10, campos: ['tipo'] }])
    expect(parearOpcoes([ativos({ quantidade: -200 })], [btg()]).divergenciasQualitativas[0]!.campos).toEqual(['quantidade'])
    expect(parearOpcoes([ativos({ operacao: 'Comprado', quantidade: 100 })], [btg({ quantidade: 100 })]).divergenciasQualitativas[0]!.campos).toEqual(['posicao'])
    expect(parearOpcoes([ativos({ tipo: 'CALL' })], [btg()]).pares).toHaveLength(0)
  })

  it('sem titular ou mês comprovado em um dos lados não há par; mês sem extrato BTG tem motivo próprio', () => {
    expect(parearOpcoes([ativos({ titular: null })], [btg()]).ativosSemPar).toEqual([{ id: 1, motivo: 'titular-ou-mes-nao-comprovado' }])
    expect(parearOpcoes([ativos()], [btg({ mes: null })]).btgSemPar).toEqual([{ id: 10, motivo: 'titular-ou-mes-nao-comprovado' }])
    expect(parearOpcoes([ativos({ mes: 2 })], [btg()]).ativosSemPar).toEqual([{ id: 1, motivo: 'sem-documento-btg-no-mes' }])
    expect(parearOpcoes([ativos({ titular: 'B' })], [btg()]).pares).toHaveLength(0)
  })

  it('duas linhas com a mesma chave de um lado são ambíguas: nada é pareado', () => {
    const r = parearOpcoes([ativos(), ativos({ id: 2 })], [btg()])
    expect(r.pares).toHaveLength(0)
    expect(r.ativosSemPar.map((x) => x.motivo)).toEqual(['ambiguo', 'ambiguo'])
    expect(r.btgSemPar).toEqual([{ id: 10, motivo: 'ambiguo' }])
  })
})

describe('consolidarProvas — corroboração externa só confirma, não cria prova', () => {
  const p = { classe: 'opcao' as const, regra: 'r' }
  it('opção da planilha confirmada pelo BTG vira duas fontes; sem prova própria a corroboração não vale', () => {
    const r = consolidarProvas([
      { id: 1, familia: 'ativos', chaveForte: null, propria: p, corroboracao: { familia: 'btg', regra: 'btg:opcoes-pareada' } },
      { id: 2, familia: 'ativos', chaveForte: null, propria: p },
      { id: 3, familia: 'ativos', chaveForte: null, propria: null, corroboracao: { familia: 'btg', regra: 'btg:opcoes-pareada' } }
    ])
    expect(r.get(1)).toMatchObject({ status: 'provada', forca: 'duas-fontes', regras: ['r', 'btg:opcoes-pareada'] })
    expect(r.get(2)).toMatchObject({ status: 'provada', forca: 'uma-fonte' })
    expect(r.get(3)).toEqual({ status: 'sem-prova' })
  })
})
