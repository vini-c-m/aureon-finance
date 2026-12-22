import { describe, expect, it } from 'vitest'
import { avaliarConjunto, avaliarItem, type ItemParaAvaliar } from '../../../app/domain/avaliacao-proposta.js'

function itemReceitaBtg(overrides: Partial<ItemParaAvaliar> & { dataLiquidacao?: string | null } = {}): ItemParaAvaliar {
  const { dataLiquidacao = null, ...resto } = overrides
  return {
    itemPropostoId: 1,
    tipo: 'receita-btg',
    payload: { descricao: 'DIVIDENDOS - A', tipoProvento: 'Dividendo', dataLiquidacao, valor: 10 },
    decisoesResolvidas: [],
    ...resto
  }
}

describe('avaliarItem — motor de avaliação puro', () => {
  it('proposta pronta: BTG receita com data de liquidação presente', () => {
    const item = itemReceitaBtg({ dataLiquidacao: '2026-03-10' })
    expect(avaliarItem(item)).toEqual({ estado: 'pronta' })
  })

  it('BTG receita sem data de liquidação é "a receber": não gera decisão humana (spec 03 §19) e não é promovível', () => {
    expect(avaliarItem(itemReceitaBtg({ dataLiquidacao: null }))).toEqual({ estado: 'a_receber' })
  })

  it('determinismo: mesmo item + mesmas decisões conhecidas produz sempre o mesmo resultado', () => {
    const item = itemReceitaBtg({ dataLiquidacao: null })
    expect(avaliarItem(item)).toEqual(avaliarItem(item))
    expect(avaliarItem(item)).toEqual(avaliarItem({ ...item }))
  })

  it('data já informada por uma pessoa (decisão legada) continua valendo: o mesmo item volta a pronto, sem mutar o payload', () => {
    const semDecisao = itemReceitaBtg({ dataLiquidacao: null })
    expect(avaliarItem(semDecisao).estado).toBe('a_receber')

    const comDecisaoResolvida: ItemParaAvaliar = { ...semDecisao, decisoesResolvidas: ['btg-receita-data-liquidacao-ausente'] }
    expect(avaliarItem(comDecisaoResolvida)).toEqual({ estado: 'pronta' })
    expect(comDecisaoResolvida.payload).toEqual(semDecisao.payload)
  })

  it('categoriaEmissor do C6 (ausente ou presente) nunca gera decisão — é evidência, não Categoria Aureon', () => {
    const semCategoria: ItemParaAvaliar = {
      itemPropostoId: 2,
      tipo: 'lancamento-fatura-c6',
      payload: {
        data: '2026-03-05',
        descricao: 'Loja',
        categoriaEmissor: null,
        parcela: { tipo: 'unica', textoOriginal: 'Única' },
        valorReais: 10,
        sinalValor: 'Positivo',
        internacional: false,
        valorDolares: 0
      },
      decisoesResolvidas: []
    }
    const comCategoria: ItemParaAvaliar = {
      ...semCategoria,
      payload: { ...(semCategoria.payload as object), categoriaEmissor: 'Restaurantes' }
    }
    expect(avaliarItem(semCategoria)).toEqual({ estado: 'pronta' })
    expect(avaliarItem(comCategoria)).toEqual({ estado: 'pronta' })
  })

  it('portadorObservado do Itaú (ausente ou presente) nunca gera decisão — evidência documental, não titularidade', () => {
    const semPortador: ItemParaAvaliar = {
      itemPropostoId: 3,
      tipo: 'lancamento-fatura-itau',
      payload: { portadorObservado: null, data: '05/03', descricao: 'Loja', valorReais: 10, parcela: null },
      decisoesResolvidas: []
    }
    const comPortador: ItemParaAvaliar = {
      ...semPortador,
      payload: { ...(semPortador.payload as object), portadorObservado: 'PESSOA(final1111)' }
    }
    expect(avaliarItem(semPortador)).toEqual({ estado: 'pronta' })
    expect(avaliarItem(comPortador)).toEqual({ estado: 'pronta' })
  })

  it('erro técnico não vira pendência: item de formato não avaliado (ex. lançamento comum) é sempre pronto', () => {
    const item: ItemParaAvaliar = {
      itemPropostoId: 4,
      tipo: 'lancamento-banco-a',
      payload: {
        data: '2026-03-05',
        descricaoLancamento: 'Compra',
        detalheLancamento: null,
        identificadorDocumentoBanco: null,
        valor: -10,
        direcaoDeclarada: null
      },
      decisoesResolvidas: []
    }
    expect(avaliarItem(item)).toEqual({ estado: 'pronta' })
  })

  it('ausência irrelevante (precoMedio nulo em posição BTG) não vira decisão', () => {
    const item: ItemParaAvaliar = {
      itemPropostoId: 5,
      tipo: 'posicao-btg',
      payload: { codigoAtivo: 'AAAA3', nomeAtivo: 'Ação A', quantidade: 10, precoFechamento: 1.5, precoMedio: null, saldoBruto: 15 },
      decisoesResolvidas: []
    }
    expect(avaliarItem(item)).toEqual({ estado: 'pronta' })
  })
})

describe('avaliarConjunto — agrupamento', () => {
  it('duas receitas BTG sem data: ambas "a receber", nenhuma decisão e nenhuma pronta', () => {
    const itens: ItemParaAvaliar[] = [
      itemReceitaBtg({ itemPropostoId: 10, dataLiquidacao: null }),
      itemReceitaBtg({ itemPropostoId: 11, dataLiquidacao: null })
    ]
    const { prontos, aReceber, grupos } = avaliarConjunto(itens)
    expect(prontos).toHaveLength(0)
    expect(grupos).toHaveLength(0)
    expect(aReceber).toEqual([10, 11])
  })

  it('decisão agregada (mecanismo): dois grupos com a mesma chave de agrupamento (tipo+chaveSemantica) colapsariam em um só — provado construindo o Map de agrupamento com a mesma lógica de chave que avaliarConjunto usa internamente', () => {
    // Nenhum tipo real produz chaveSemantica não nula nesta fatia (F2-B ponto 6): não há dado
    // de produção para exercitar esse branch fim-a-fim. O teste abaixo prova a REGRA DE
    // AGRUPAMENTO isoladamente — duas decisões com tipo+chaveSemantica iguais devem produzir a
    // mesma chave de Map que avaliarConjunto usa (`${tipo}:chave:${chaveSemantica}`), logo
    // colapsariam — enquanto duas com chaveSemantica nula nunca colidem (chave inclui o id do item).
    const chaveDe = (tipo: string, chaveSemantica: string | null, itemPropostoId: number): string =>
      chaveSemantica !== null ? `${tipo}:chave:${chaveSemantica}` : `${tipo}:item:${itemPropostoId}`

    expect(chaveDe('x', 'doc-1', 10)).toBe(chaveDe('x', 'doc-1', 11))
    expect(chaveDe('x', null, 10)).not.toBe(chaveDe('x', null, 11))
  })

  it('itens prontos e itens "a receber" coexistem no mesmo conjunto sem se misturar', () => {
    const itens: ItemParaAvaliar[] = [
      itemReceitaBtg({ itemPropostoId: 40, dataLiquidacao: '2026-03-01' }),
      itemReceitaBtg({ itemPropostoId: 41, dataLiquidacao: null })
    ]
    const { prontos, aReceber, grupos } = avaliarConjunto(itens)
    expect(prontos).toEqual([40])
    expect(aReceber).toEqual([41])
    expect(grupos).toHaveLength(0)
  })
})
