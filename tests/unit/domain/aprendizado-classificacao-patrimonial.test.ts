import { describe, expect, it } from 'vitest'
import { identificarAtivo } from '../../../app/domain/identidade-ativo.js'
import {
  resolverEstadoClassificacaoPatrimonial,
  resolverRegraAprendida,
  type RegraAprendidaClassificacaoPatrimonial
} from '../../../app/domain/aprendizado-classificacao-patrimonial.js'

const REGRA_XP_NOME_X: RegraAprendidaClassificacaoPatrimonial = {
  id: 1,
  identidade: identificarAtivo('Nome X', 'posicao-xp'),
  categoria: 'Renda Variável',
  subcategoria: 'Fundo Imobiliário',
  versao: 1
}

const REGRA_BTG_ACOES_AAAA3: RegraAprendidaClassificacaoPatrimonial = {
  id: 2,
  identidade: identificarAtivo('AAAA3', 'posicao-btg'),
  categoria: 'Renda Variável',
  subcategoria: 'Ações Brasil',
  versao: 1
}

describe('aprendizado-classificacao-patrimonial — resolverRegraAprendida', () => {
  it('1) mesmo nome + mesma origem → regra aprendida encontrada', () => {
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    expect(resolverRegraAprendida(identidade, [REGRA_XP_NOME_X])).toEqual({
      tipo: 'correspondencia_unica',
      categoria: 'Renda Variável',
      subcategoria: 'Fundo Imobiliário',
      regraId: 1,
      regraVersao: 1
    })
  })

  it('2) mesmo nome + origem diferente → regra NÃO encontrada', () => {
    const identidade = identificarAtivo('Nome X', 'posicao-btg-fundos')
    expect(resolverRegraAprendida(identidade, [REGRA_XP_NOME_X])).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('3) identificador forte equivalente entre origemTipos → regra encontrada', () => {
    const identidade = identificarAtivo('AAAA3', 'posicao-btg-renda-fixa')
    expect(resolverRegraAprendida(identidade, [REGRA_BTG_ACOES_AAAA3])).toEqual({
      tipo: 'correspondencia_unica',
      categoria: 'Renda Variável',
      subcategoria: 'Ações Brasil',
      regraId: 2,
      regraVersao: 1
    })
  })

  it('8) normalização de nome não cria equivalência entre fontes', () => {
    const regraAtivos: RegraAprendidaClassificacaoPatrimonial = {
      id: 3,
      identidade: identificarAtivo('  NOME X  ', 'posicao-ativos'),
      categoria: 'Renda Variável',
      subcategoria: 'Fundo Imobiliário',
      versao: 1
    }
    const identidadeXp = identificarAtivo('nome x', 'posicao-xp')
    expect(resolverRegraAprendida(identidadeXp, [regraAtivos])).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('9) determinístico: mesma identidade + mesmas regras produzem o mesmo resultado em reexecuções', () => {
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const r1 = resolverRegraAprendida(identidade, [REGRA_XP_NOME_X])
    const r2 = resolverRegraAprendida(identidade, [REGRA_XP_NOME_X])
    expect(r1).toEqual(r2)
  })

  it('duas regras apontando para o MESMO alvo não geram conflito', () => {
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const duplicada: RegraAprendidaClassificacaoPatrimonial = { ...REGRA_XP_NOME_X, id: 99 }
    expect(resolverRegraAprendida(identidade, [REGRA_XP_NOME_X, duplicada]).tipo).toBe('correspondencia_unica')
  })

  it('regras para alvos diferentes na mesma identidade geram conflito, nunca escolhe sozinho', () => {
    const identidade = identificarAtivo('Nome X', 'posicao-xp')
    const alvoDiferente: RegraAprendidaClassificacaoPatrimonial = { ...REGRA_XP_NOME_X, id: 5, categoria: 'Renda Fixa', subcategoria: 'CDB' }
    const resultado = resolverRegraAprendida(identidade, [REGRA_XP_NOME_X, alvoDiferente])
    expect(resultado.tipo).toBe('conflito')
    if (resultado.tipo === 'conflito') expect(resultado.candidatos).toHaveLength(2)
  })
})

describe('aprendizado-classificacao-patrimonial — resolverEstadoClassificacaoPatrimonial (precedência)', () => {
  it('4) manual vence automático', () => {
    const resultado = resolverEstadoClassificacaoPatrimonial({
      manualExistente: { categoria: 'Renda Fixa', subcategoria: 'CDB' },
      identidade: identificarAtivo('Nome X', 'posicao-xp'),
      regrasAprendidas: [],
      resultadoAutomatico: { categoria: 'Renda Variável', subcategoria: 'Ações Brasil' },
      falhaIngestao: false
    })
    expect(resultado).toEqual({ estado: 'manual_ocorrencia', categoria: 'Renda Fixa', subcategoria: 'CDB' })
  })

  it('5) automático nunca sobrescreve manual (manual aprendida também vence resultado automático)', () => {
    const resultado = resolverEstadoClassificacaoPatrimonial({
      manualExistente: null,
      identidade: identificarAtivo('Nome X', 'posicao-xp'),
      regrasAprendidas: [REGRA_XP_NOME_X],
      resultadoAutomatico: { categoria: 'Renda Fixa', subcategoria: 'CDB' },
      falhaIngestao: false
    })
    expect(resultado).toEqual({
      estado: 'manual_aprendida',
      categoria: 'Renda Variável',
      subcategoria: 'Fundo Imobiliário',
      regraId: 1,
      regraVersao: 1
    })
  })

  it('6) ausência de regra aprendida → mantém classificação automática/BDI quando existente', () => {
    const resultado = resolverEstadoClassificacaoPatrimonial({
      manualExistente: null,
      identidade: identificarAtivo('Outro Nome', 'posicao-xp'),
      regrasAprendidas: [REGRA_XP_NOME_X],
      resultadoAutomatico: { categoria: 'Renda Fixa', subcategoria: 'CDB' },
      falhaIngestao: false
    })
    expect(resultado).toEqual({ estado: 'automatica', categoria: 'Renda Fixa', subcategoria: 'CDB' })
  })

  it('7) ausência total → sem classificação', () => {
    const resultado = resolverEstadoClassificacaoPatrimonial({
      manualExistente: null,
      identidade: identificarAtivo('Outro Nome', 'posicao-xp'),
      regrasAprendidas: [],
      resultadoAutomatico: null,
      falhaIngestao: false
    })
    expect(resultado).toEqual({ estado: 'sem_classificacao' })
  })

  it('falha de ingestão nunca é confundida com "sem classificação"', () => {
    const resultado = resolverEstadoClassificacaoPatrimonial({
      manualExistente: null,
      identidade: null,
      regrasAprendidas: [],
      resultadoAutomatico: null,
      falhaIngestao: true
    })
    expect(resultado).toEqual({ estado: 'falha_ingestao' })
  })

  it('9) determinístico: mesma entrada produz o mesmo estado em reexecuções', () => {
    const entrada = {
      manualExistente: null,
      identidade: identificarAtivo('Nome X', 'posicao-xp'),
      regrasAprendidas: [REGRA_XP_NOME_X],
      resultadoAutomatico: null,
      falhaIngestao: false
    }
    expect(resolverEstadoClassificacaoPatrimonial(entrada)).toEqual(resolverEstadoClassificacaoPatrimonial(entrada))
  })
})
