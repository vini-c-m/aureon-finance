import { describe, expect, it } from 'vitest'
import { resolverCategoriaEmissor, type MapeamentoEmissorAtivo } from '../../../app/domain/mapeamento-emissor-c6.js'

const MAPEAMENTO_SINTETICO: MapeamentoEmissorAtivo[] = [
  { id: 1, chaveNormalizada: 't&e companhia aérea', categoria: 'Lazer e Viagens', subcategoria: 'Passagens Aéreas', versao: 1 }
]

describe('mapeamento-emissor-c6 — resolverCategoriaEmissor (igualdade exata, nunca substring)', () => {
  it('categoriaEmissor null nunca corresponde', () => {
    expect(resolverCategoriaEmissor(null, MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('correspondência exata (case-insensitive, trim) resolve o alvo mapeado', () => {
    expect(resolverCategoriaEmissor('  T&E Companhia Aérea  ', MAPEAMENTO_SINTETICO)).toEqual({
      tipo: 'correspondencia_unica',
      categoria: 'Lazer e Viagens',
      subcategoria: 'Passagens Aéreas',
      mapeamentoId: 1,
      mapeamentoVersao: 1
    })
  })

  it('valor de emissor sem mapeamento correspondente não classifica', () => {
    expect(resolverCategoriaEmissor('Transporte', MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('nunca casa por substring — só igualdade exata da chave inteira', () => {
    expect(resolverCategoriaEmissor('T&E Companhia Aérea Internacional', MAPEAMENTO_SINTETICO)).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('mesma chave normalizada mapeada para alvos distintos gera conflito, nunca escolhe sozinho', () => {
    const comConflito: MapeamentoEmissorAtivo[] = [
      { id: 1, chaveNormalizada: 'transporte', categoria: 'Transporte', subcategoria: 'Gasolina', versao: 1 },
      { id: 2, chaveNormalizada: 'transporte', categoria: 'Despesas das Meninas', subcategoria: 'Transporte Ines', versao: 1 }
    ]
    const resultado = resolverCategoriaEmissor('Transporte', comConflito)
    expect(resultado.tipo).toBe('conflito')
    if (resultado.tipo === 'conflito') {
      expect(resultado.candidatos).toHaveLength(2)
    }
  })
})
