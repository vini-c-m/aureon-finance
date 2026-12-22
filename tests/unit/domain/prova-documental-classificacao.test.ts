import { describe, expect, it } from 'vitest'
import { chaveForteDe, consolidarProvas, provarClasseDaPosicao, type FatosDocumentais } from '../../../app/domain/prova-documental-classificacao.js'

const base: FatosDocumentais = { origemTipo: 'posicao-ativos', chave: '', nome: '', classeDeclarada: null, tipoOpcao: null, taxa: null }
const prova = (f: Partial<FatosDocumentais>) => provarClasseDaPosicao({ ...base, ...f })

describe('provarClasseDaPosicao — classe que o documento declara (nunca a categoria do usuário)', () => {
  it('opção: exige o tipo "Opção" declarado, PUT/CALL declarado e código no formato de opção', () => {
    const ok = { chave: 'PETRV300 (vendido)', nome: 'PETRV300 (vendido)', classeDeclarada: 'Opção', tipoOpcao: 'PUT' }
    expect(prova(ok)?.classe).toBe('opcao')
    expect(prova({ ...ok, tipoOpcao: null })).toBeNull()
    expect(prova({ ...ok, classeDeclarada: 'Saúde' })).toBeNull()
    expect(prova({ ...ok, chave: 'XYZ' })).toBeNull()
  })

  it('ação e BDR: código B3; no BTG o bloco declarado precisa concordar', () => {
    expect(prova({ chave: 'ODPV3', nome: 'ODPV3', classeDeclarada: 'Saúde' })?.classe).toBe('acao-brasil')
    expect(prova({ origemTipo: 'posicao-btg', chave: 'ODPV3', nome: 'ODONTOPREV ON', classeDeclarada: 'Ações' })?.classe).toBe('acao-brasil')
    expect(prova({ origemTipo: 'posicao-btg', chave: 'ODPV3', nome: 'ODONTOPREV ON', classeDeclarada: 'ETF' })).toBeNull()
    expect(prova({ origemTipo: 'posicao-btg', chave: 'M1TA34', nome: 'META DRN', classeDeclarada: 'BDR' })?.classe).toBe('bdr')
  })

  it('FII: só o bloco "Fundos Listados" do BTG com "FII" no início do nome; fundo não listado com "FII" no nome NÃO prova', () => {
    expect(prova({ origemTipo: 'posicao-btg', chave: 'HGLG11', nome: 'FII HGLG PAXCI', classeDeclarada: 'Fundos Listados' })?.classe).toBe('fii')
    expect(prova({ origemTipo: 'posicao-btg', chave: 'XPTO11', nome: 'ETF IVVB', classeDeclarada: 'Fundos Listados' })).toBeNull()
    expect(prova({ origemTipo: 'posicao-btg-fundos', chave: 'BTG INCORPORACAO FII RESP LIMITADA', nome: 'BTG INCORPORACAO FII RESP LIMITADA' })).toBeNull()
    // código …11 sozinho nunca prova nada (mistura FII, ETF e cripto)
    expect(prova({ chave: 'HGLG11', nome: 'HGLG11', classeDeclarada: 'Papeis' })).toBeNull()
  })

  it('renda fixa privada do BTG: banner da classe + taxa impressa; Ativos: nome e setor concordando', () => {
    expect(prova({ origemTipo: 'posicao-btg-renda-fixa', chave: 'LCA-X', nome: 'BANCO', classeDeclarada: 'LCA', taxa: '90,00% do CDI' })?.classe).toBe('lca-cdi')
    expect(prova({ origemTipo: 'posicao-btg-renda-fixa', chave: 'DEB-X', nome: 'EMISSOR', classeDeclarada: 'Debênture', taxa: 'IPCA + 8,20%' })?.classe).toBe('deb-ipca')
    expect(prova({ origemTipo: 'posicao-btg-renda-fixa', chave: 'LCA-X', nome: 'BANCO', classeDeclarada: 'LCA', taxa: null })).toBeNull()
    expect(prova({ chave: 'Tesouro Selic 2028', nome: 'Tesouro Selic 2028', classeDeclarada: 'Tesouro Direto' })?.classe).toBe('tesouro-selic')
    expect(prova({ chave: 'CRA Pré 11,96% 15/09/2033', nome: 'CRA Pré 11,96% 15/09/2033', classeDeclarada: 'Debênture' })).toBeNull() // setor discorda do instrumento
  })

  it('fundo DI do BTG: "DI" e "FIRF" no nome; previdência: o nome do fundo declara Previdência; alternativo: classe do XP', () => {
    expect(prova({ origemTipo: 'posicao-btg-fundos', chave: 'Mapfre Confianza DI FIRFRef CrPr', nome: 'Mapfre Confianza DI FIRFRef CrPr' })?.classe).toBe('fundo-di')
    expect(prova({ origemTipo: 'posicao-btg-fundos', chave: 'Fundo Qualquer FIRF', nome: 'Fundo Qualquer FIRF' })).toBeNull()
    expect(prova({ chave: 'Arca Grão Previdência Access', nome: 'Arca Grão Previdência Access', classeDeclarada: 'Fundo Multimercado' })?.classe).toBe('previdencia')
    expect(prova({ chave: 'Vinci Capital Partners', nome: 'Vinci Capital Partners', classeDeclarada: 'Fundo Multimercado' })).toBeNull()
    expect(prova({ origemTipo: 'posicao-xp', chave: 'Vinci IV FIP', nome: 'Vinci IV FIP', classeDeclarada: 'Alternativos' })?.classe).toBe('alternativo')
  })
})

describe('consolidarProvas — só o código B3 inteiro cruza fontes', () => {
  const p = (classe: 'acao-brasil' | 'fii') => ({ classe, regra: 'r' })

  it('duas famílias provando a mesma classe = duas fontes; uma só = uma fonte', () => {
    const r = consolidarProvas([
      { id: 1, familia: 'ativos', chaveForte: 'odpv3', propria: p('acao-brasil') },
      { id: 2, familia: 'btg', chaveForte: 'odpv3', propria: p('acao-brasil') },
      { id: 3, familia: 'ativos', chaveForte: null, propria: p('acao-brasil') }
    ])
    expect(r.get(1)).toMatchObject({ status: 'provada', forca: 'duas-fontes', via: 'propria' })
    expect(r.get(2)).toMatchObject({ status: 'provada', forca: 'duas-fontes' })
    expect(r.get(3)).toMatchObject({ status: 'provada', forca: 'uma-fonte' })
  })

  it('linha sem prova própria herda do MESMO código em outra fonte, marcada como "mesmo-codigo" e só uma fonte', () => {
    const r = consolidarProvas([
      { id: 1, familia: 'ativos', chaveForte: 'hglg11', propria: null },
      { id: 2, familia: 'btg', chaveForte: 'hglg11', propria: p('fii') }
    ])
    expect(r.get(1)).toMatchObject({ status: 'provada', classe: 'fii', forca: 'uma-fonte', via: 'mesmo-codigo' })
  })

  it('classes diferentes no mesmo ativo = conflito para todas as linhas, sem desempate', () => {
    const r = consolidarProvas([
      { id: 1, familia: 'ativos', chaveForte: 'xxxx11', propria: p('acao-brasil') },
      { id: 2, familia: 'btg', chaveForte: 'xxxx11', propria: p('fii') }
    ])
    expect(r.get(1)).toMatchObject({ status: 'conflito' })
    expect(r.get(2)).toMatchObject({ status: 'conflito' })
  })

  it('mesmo NOME em fontes diferentes nunca é o mesmo ativo (sem chave forte, cada linha é um grupo)', () => {
    const r = consolidarProvas([
      { id: 1, familia: 'ativos', chaveForte: null, propria: null },
      { id: 2, familia: 'xp', chaveForte: null, propria: p('fii') }
    ])
    expect(r.get(1)).toEqual({ status: 'sem-prova' })
  })

  it('chaveForteDe: só código B3 inteiro (BTG sempre; Ativos quando o nome inteiro é o código)', () => {
    expect(chaveForteDe('HGLG11', 'posicao-ativos')).toBe('hglg11')
    expect(chaveForteDe('ITUB3 (vendido)', 'posicao-ativos')).toBe('itub3')
    expect(chaveForteDe('Tesouro Selic 2028', 'posicao-ativos')).toBeNull()
    expect(chaveForteDe('Arca Grão Previdência Access', 'posicao-xp')).toBeNull()
  })
})
