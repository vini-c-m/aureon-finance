import { describe, expect, it } from 'vitest'
import { classeEstruturalDaChave, classeEstruturalDaPosicao } from '../../../app/domain/classificacao-patrimonial-estrutural.js'
import { resolverCategoriaAtivoPorNomeAbreviado, type MapeamentoAtivoAtivo } from '../../../app/domain/mapeamento-categoria-ativo.js'
import { derivarEstruturalPatrimonial, type MapeamentoBase } from '../../../app/domain/base-conhecimento.js'

/** S7 — classes estruturais de renda fixa privada, sinônimos do Tesouro e nome abreviado. Nomes 100% sintéticos. */

describe('classe estrutural: Tesouro pelo nome do título (LFT, NTN-B, NTN-F)', () => {
  it('LFT = Selic, NTN-B = IPCA+, NTN-F = prefixado; só no início do nome e com fronteira de palavra', () => {
    expect(classeEstruturalDaChave('LFT mar/2028')).toBe('tesouro-selic')
    expect(classeEstruturalDaChave('lft')).toBe('tesouro-selic')
    expect(classeEstruturalDaChave('NTN-B - ago/2060')).toBe('tesouro-ipca')
    expect(classeEstruturalDaChave('ntn-f - jan/2033')).toBe('tesouro-pre')
    expect(classeEstruturalDaChave('LFTS11')).toBeNull() // código de fundo, não o título
    expect(classeEstruturalDaChave('Fundo LFT Exemplo')).toBeNull()
    expect(classeEstruturalDaChave('NTN-C 2031')).toBeNull()
  })
})

describe('classe estrutural: renda fixa privada = instrumento + indexador explícitos no nome', () => {
  it('reconhece CRA pré, CRI/Debênture IPCA+ e LCA CDI, com acento, caixa e ordem diferentes', () => {
    expect(classeEstruturalDaChave('CRA Pré 11,96% 15/09/2033')).toBe('cra-pre')
    expect(classeEstruturalDaChave('cra opea set/2033 11,96%')).toBe('cra-pre') // taxa sem indexador: como o catálogo trata os CRAs de taxa fixa
    expect(classeEstruturalDaChave('CRI Pós 9,8% IPCA+ 27/01/2034 Emissor')).toBe('cri-ipca')
    expect(classeEstruturalDaChave('cri | canal ipca + 9,80%')).toBe('cri-ipca')
    expect(classeEstruturalDaChave('Debênture incentivada Pós 8,2% IPCA+ 15/05/2043')).toBe('deb-ipca')
    expect(classeEstruturalDaChave('deb igua ipca + 8,20%')).toBe('deb-ipca')
    expect(classeEstruturalDaChave('LCA Pós 93% CDI 13/05/2026 Banco')).toBe('lca-cdi')
    expect(classeEstruturalDaChave('lca 92% cdi')).toBe('lca-cdi')
  })

  it('não reconhece: indexador ausente ou ambíguo, outra combinação, código de emissão, instrumento que não é a 1ª palavra', () => {
    expect(classeEstruturalDaChave('CRI Pós 9,8% CDI')).toBeNull() // CRI só vale com IPCA
    expect(classeEstruturalDaChave('CRA IPCA+ 7%')).toBeNull() // CRA só vale pré
    expect(classeEstruturalDaChave('LCA 9% IPCA e CDI')).toBeNull() // ambíguo
    expect(classeEstruturalDaChave('LCA 93%')).toBeNull() // sem indexador
    expect(classeEstruturalDaChave('deb mez 5 transmissora - jan/2046')).toBeNull() // sem indexador
    expect(classeEstruturalDaChave('cra02300hwk')).toBeNull() // código de emissão
    expect(classeEstruturalDaChave('deb-irjs14')).toBeNull()
    expect(classeEstruturalDaChave('Fundo CRA Pré 12%')).toBeNull()
    expect(classeEstruturalDaChave('CDB Banco 110% CDI')).toBeNull() // CDB fora do escopo
  })

  it('posição dos Ativos exige nome E setor declarado concordando; outras fontes nunca', () => {
    const nome = 'LCA Pós 93% CDI 13/05/2026 Banco'
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'LCA', chave: nome })).toBe('lca-cdi')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'CRA', chave: nome })).toBeNull() // setor contradiz o nome
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: null, chave: nome })).toBeNull() // sem setor: sem evidência independente
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-ativos', classeDeclarada: 'Debênture incentivada', chave: 'Debênture incentivada Pós 8,2% IPCA+ 2043' })).toBe('deb-ipca')
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-xp', classeDeclarada: 'LCA', chave: nome })).toBeNull()
    expect(classeEstruturalDaPosicao({ origemTipo: 'posicao-btg-renda-fixa', classeDeclarada: 'LCA', chave: 'LCA-26C00213276' })).toBeNull()
  })
})

describe('classe derivada do catálogo do usuário: só com unanimidade', () => {
  const m = (chave: string, subcategoria: string, estado: MapeamentoBase['estado'] = 'ativa'): MapeamentoBase => ({ chave, alvo: { categoria: 'Renda Fixa', subcategoria }, alvosOriginais: [], estado, motivos: [] })

  it('cria o par das novas classes quando todas as entradas ativas da classe concordam; entrada em revisão e código de emissão não contam', () => {
    const { estrutural, conflitos } = derivarEstruturalPatrimonial([
      m('cra x set/2033 11,96%', 'Pré-Fixada'),
      m('cra | y 13,20%', 'Pré-Fixada'),
      m('cra02300hwk', 'Inflação'), // código: fora da classe
      m('lca 92% cdi', 'Pós-fixada'),
      m('lca 93% cdi', 'Pós-fixada'),
      m('cri | z ipca + 9,80%', 'Inflação'),
      m('lft', 'Pós-Fixada'),
      m('ntn-b - 2035', 'Inflação')
    ])
    expect(conflitos).toEqual([])
    const porClasse = Object.fromEntries(estrutural.map((e) => [e.classe, [e.alvo.subcategoria, e.evidencias]]))
    expect(porClasse).toMatchObject({ 'cra-pre': ['Pré-Fixada', 2], 'lca-cdi': ['Pós-fixada', 2], 'cri-ipca': ['Inflação', 1], 'tesouro-selic': ['Pós-Fixada', 1], 'tesouro-ipca': ['Inflação', 1] })
    expect(porClasse['deb-ipca']).toBeUndefined() // sem evidência no catálogo: sem par
  })

  it('divergência dentro da classe vira conflito e a classe fica sem par (nunca por maioria)', () => {
    const { estrutural, conflitos } = derivarEstruturalPatrimonial([m('lca 92% cdi', 'Pós-fixada'), m('lca 93% cdi', 'Pós-Fixada'), m('lca 94% cdi', 'Pós-fixada')])
    expect(estrutural.some((e) => e.classe === 'lca-cdi')).toBe(false)
    expect(conflitos).toMatchObject([{ tipo: 'estrutural_divergente', classe: 'lca-cdi' }])
  })
})

describe('nome abreviado ou estendido do catálogo (palavras inteiras, do início)', () => {
  const cat = (id: number, chave: string, subcategoria = 'Alternativo', categoria = 'Renda Variável'): MapeamentoAtivoAtivo => ({ id, chaveNormalizada: chave, categoria, subcategoria, versao: 1 })
  const CATALOGO = [
    cat(1, 'vinci capital partners iv - classe a - advisory'),
    cat(2, 'vinci capital partners iv fip classe a - trend'),
    cat(3, 'arca grao previdencia access fic fim', 'Fundo de Previdência'),
    cat(4, 'arca grao', 'Fundo de Previdência'),
    cat(5, 'alaska 100', 'Fundo de Previdência')
  ]

  it('a) nome da posição é o início de entradas mais longas que concordam (sem acento); b) entrada específica é o início do nome da posição', () => {
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Partners', CATALOGO)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Alternativo' })
    expect(resolverCategoriaAtivoPorNomeAbreviado('Arca Grão Previdência Access', CATALOGO)).toMatchObject({ tipo: 'correspondencia_unica', subcategoria: 'Fundo de Previdência', mapeamentoId: 3 })
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Partners IV - Classe A - Advisory FIP Multiest', CATALOGO)).toMatchObject({ tipo: 'correspondencia_unica', mapeamentoId: 1 })
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Partners IV FIP Classe A - Trend PE XIX FIC FI RL', CATALOGO)).toMatchObject({ tipo: 'correspondencia_unica', mapeamentoId: 2 })
  })

  it('não casa: entrada curta demais no sentido (b), nome curto demais no sentido (a), meio do nome, palavra cortada', () => {
    expect(resolverCategoriaAtivoPorNomeAbreviado('Alaska 100 Icatu Previdenciário', CATALOGO)).toEqual({ tipo: 'sem_correspondencia' }) // 'alaska 100' tem só 2 palavras
    expect(resolverCategoriaAtivoPorNomeAbreviado('Arca Grão', CATALOGO)).toEqual({ tipo: 'sem_correspondencia' }) // 2 palavras
    expect(resolverCategoriaAtivoPorNomeAbreviado('Capital Partners IV', CATALOGO)).toEqual({ tipo: 'sem_correspondencia' }) // meio do nome
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Part', CATALOGO)).toEqual({ tipo: 'sem_correspondencia' }) // palavra cortada
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Partners IV - Classe A - Advisory', CATALOGO)).toEqual({ tipo: 'sem_correspondencia' }) // igual à entrada: é o caminho exato
    expect(resolverCategoriaAtivoPorNomeAbreviado(null, CATALOGO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('entradas que casam com pares diferentes são conflito: nada é escolhido', () => {
    const conflitante = [...CATALOGO, cat(6, 'vinci capital partners iii fip', 'Multimercado')]
    expect(resolverCategoriaAtivoPorNomeAbreviado('Vinci Capital Partners', conflitante)).toMatchObject({ tipo: 'conflito' })
  })
})
