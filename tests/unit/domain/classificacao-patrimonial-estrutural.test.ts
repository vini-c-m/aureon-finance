import { describe, expect, it } from 'vitest'
import { classeEstruturalDaChave, classeEstruturalDaPosicao } from '../../../app/domain/classificacao-patrimonial-estrutural.js'

describe('classe estrutural pela chave (nome/código)', () => {
  it('convenção B3: ação ON/PN termina em 3–8; BDR em 32–35', () => {
    for (const c of ['ABCD3', 'ABCD4', 'abcd8', 'ABCD 6']) expect(classeEstruturalDaChave(c)).toBe('acao-brasil')
    for (const c of ['ABCD34', 'abcd32', 'ABCD35', 'ABCD 33']) expect(classeEstruturalDaChave(c)).toBe('bdr')
  })

  it('NÃO é classe: código em 11 (FII/ETF/cripto), unit, opção, código sem letras, fundo por nome', () => {
    for (const c of ['ABCD11', 'ABCD1', 'ABCD9', 'ABCD36', 'ABC3', 'ABCDE3', 'ABCDA123', '1234', 'Fundo Sintetico Prev FIC FI']) expect(classeEstruturalDaChave(c), c).toBeNull()
  })

  it('Tesouro Direto por indexador no nome (Selic, IPCA, Prefixado/Pré fixado); Tesouro sem indexador reconhecido não classifica', () => {
    expect(classeEstruturalDaChave('Tesouro Selic 2029')).toBe('tesouro-selic')
    expect(classeEstruturalDaChave('Tesouro IPCA+ com Juros Semestrais 2035')).toBe('tesouro-ipca')
    expect(classeEstruturalDaChave('Tesouro IPCA 2060')).toBe('tesouro-ipca')
    expect(classeEstruturalDaChave('Tesouro Prefixado com Juros Semestrais 2033')).toBe('tesouro-pre')
    expect(classeEstruturalDaChave('Tesouro Pré fixado 2033')).toBe('tesouro-pre')
    expect(classeEstruturalDaChave('Tesouro Renda+ 2065')).toBeNull()
  })

  it('sufixo "(vendido)" não faz parte da identidade (mesma normalização do catálogo)', () => {
    expect(classeEstruturalDaChave('ABCD34 (vendido)')).toBe('bdr')
    expect(classeEstruturalDaChave('Tesouro Selic 2029 (vendido)')).toBe('tesouro-selic')
  })
})

describe('classe estrutural da posição (usa também o que o documento declara)', () => {
  it('BTG: bloco "BDR" → bdr; bloco "Ações" só com código de ação; ETF e Fundos Listados nunca', () => {
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'BDR', chave: 'XXXX34' })).toBe('bdr')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'Ações', chave: 'XXXX4' })).toBe('acao-brasil')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'Ações', chave: 'XXXX11' })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'ETF', chave: 'XXXX11' })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: 'Fundos Listados', chave: 'XXXX11' })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg', classeDeclarada: null, chave: 'XXXX4' })).toBeNull()
  })

  it('Ativos: só o código decide (o setor é rótulo livre); outras fontes não têm classe estrutural por código', () => {
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Consumo', chave: 'XXXX3' })).toBe('acao-brasil')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Consumo', chave: 'XXXX35' })).toBe('bdr')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Fundo de índice', chave: 'XXXX11' })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-xp', classeDeclarada: 'Alternativos', chave: 'XXXX4' })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg-fundos', classeDeclarada: null, chave: 'Fundo Sintetico' })).toBeNull()
  })

  it('Tesouro vale em qualquer fonte, pelo nome', () => {
    for (const origemTipo of ['posicao-ativos', 'posicao-xp', 'posicao-btg-renda-fixa']) expect(classeEstruturalDaPosicao({ origemTipo, classeDeclarada: 'Tesouro Direto', chave: 'Tesouro Selic 2029' })).toBe('tesouro-selic')
  })
})
