import { describe, expect, it } from 'vitest'
import { CLASSES_ESTRUTURAIS, PAR_PADRAO_DA_CLASSE, parPadraoDaPosicao } from '../../../app/domain/classificacao-patrimonial-estrutural.js'
import { TAXONOMIA_PADRAO_PATRIMONIAL } from '../../../app/domain/taxonomia-padrao.js'

/** D2 (aprovada pós-, opção b restrita): par da taxonomia PADRÃO só com evidência estrutural ou instrumento declarado por igualdade exata. Nomes sintéticos. */
describe('Par padrão do produto para posição sem base ativa', () => {
  it('toda classe estrutural tem par padrão, e todo par existe na taxonomia padrão patrimonial (nunca categoria inventada)', () => {
    const padrao = new Set(TAXONOMIA_PADRAO_PATRIMONIAL.map((e) => `${e.categoria}/${e.subcategoria}`))
    for (const c of CLASSES_ESTRUTURAIS) expect(padrao.has(`${PAR_PADRAO_DA_CLASSE[c].categoria}/${PAR_PADRAO_DA_CLASSE[c].subcategoria}`), c).toBe(true)
  })

  it('classe estrutural: ação (código + bloco), BDR, Tesouro pelo título, renda fixa privada com instrumento e indexador confirmados', () => {
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'Ações', chave: 'ABCD3' })).toEqual({ categoria: 'Renda Variável', subcategoria: 'Ações Brasil', chave: 'patrimonio-padrao:classe:acao-brasil' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'BDR', chave: 'ABCD34' })).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Ações Internacionais' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Bens Industriais', chave: 'ABCD4' })).toMatchObject({ subcategoria: 'Ações Brasil' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-xp', classeDeclarada: null, chave: 'Tesouro IPCA+ 2035' })).toMatchObject({ categoria: 'Renda Fixa', subcategoria: 'Tesouro Direto' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'CRI', chave: 'CRI SINTETICO IPCA + 6%' })).toMatchObject({ subcategoria: 'Crédito Privado', chave: 'patrimonio-padrao:classe:cri-ipca' })
  })

  it('instrumento declarado pelo documento, por igualdade EXATA a uma lista fechada', () => {
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Debênture incentivada', chave: 'DEB SINTETICA' })).toEqual({ categoria: 'Renda Fixa', subcategoria: 'Crédito Privado', chave: 'patrimonio-padrao:declarada:posicao-ativos:debenture incentivada' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Tesouro Direto', chave: 'Titulo Sintetico 2030' })).toMatchObject({ subcategoria: 'Tesouro Direto' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'LCA', chave: 'LCA SINTETICA' })).toMatchObject({ subcategoria: 'Títulos Bancários' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-btg-renda-fixa', classeDeclarada: 'Debênture', chave: 'DEBX12' })).toMatchObject({ subcategoria: 'Crédito Privado' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-btg-renda-fixa', classeDeclarada: 'LCA', chave: 'LCA-X' })).toMatchObject({ subcategoria: 'Títulos Bancários' })
  })

  it('segmento de fundo imobiliário só com código de fundo listado (4 letras + 11)', () => {
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Papeis', chave: 'ABCD11' })).toMatchObject({ categoria: 'Renda Variável', subcategoria: 'Fundos Imobiliários' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Lajes Corporativas', chave: 'ABCD11' })).toMatchObject({ subcategoria: 'Fundos Imobiliários' })
    expect(parPadraoDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Papeis', chave: 'Fundo Sintetico' })).toBeNull()
  })

  it('NÃO classifica (sem evidência suficiente): rótulos ambíguos, quase-iguais, ETF, fundos sem instrumento, código 11 sem segmento, fonte sem lista', () => {
    const nulos: Array<[string, string | null, string]> = [
      ['posicao-btg', 'Fundos Listados', 'ABCD11'], // FII e ETF no mesmo bloco
      ['posicao-btg', 'ETF', 'ABCD11'],
      ['posicao-ativos', 'Fundo Multimercado', 'FUNDO SINTETICO'], // pode ser previdência
      ['posicao-ativos', 'Fundos de Ações', 'FUNDO SINTETICO'],
      ['posicao-ativos', 'Fundo de índice', 'ABCD11'],
      ['posicao-ativos', 'Varejo', 'ABCD11'], // setor de ação e segmento de FII
      ['posicao-ativos', 'Misto', 'ABCD11'],
      ['posicao-ativos', 'Outros', 'ABCD11'],
      ['posicao-ativos', 'Debenture', 'DEB SINTETICA'], // não é o rótulo exato desta fonte
      ['posicao-ativos', 'Tesouro', 'Titulo Sintetico'],
      ['posicao-xp', 'Alternativos', 'FUNDO SINTETICO'],
      ['posicao-xp', 'Pós-Fixado', 'CDB SINTETICO'],
      ['posicao-btg-fundos', null, 'FUNDO SINTETICO'],
      ['posicao-ativos', null, 'ABCD11']
    ]
    for (const [origemTipo, classeDeclarada, chave] of nulos) expect(parPadraoDaPosicao({ origemTipo, classeDeclarada, chave }), `${origemTipo}:${classeDeclarada}`).toBeNull()
  })
})
