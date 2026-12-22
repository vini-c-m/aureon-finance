import { describe, expect, it } from 'vitest'
import { encontrarCorrespondencia, type RegraAtiva } from '../../../app/domain/regra-categorizacao.js'

const REGRA_IFOOD: RegraAtiva = { id: 1, chaveNormalizada: 'ifood', categoria: 'Alimentação', subcategoria: 'Restaurante', versao: 1 }
const REGRA_UBER: RegraAtiva = { id: 2, chaveNormalizada: 'uber', categoria: 'Transporte', subcategoria: 'Gasolina', versao: 1 }
const REGRA_UBER_EATS: RegraAtiva = { id: 3, chaveNormalizada: 'uber eats', categoria: 'Alimentação', subcategoria: 'Restaurante', versao: 2 }

describe('regra-categorizacao — encontrarCorrespondencia (F3-E §4, sem fuzzy)', () => {
  it('zero correspondências válidas: nenhuma palavra-chave ativa aparece no texto', () => {
    const resultado = encontrarCorrespondencia('COMPRA MERCADO XYZ', [REGRA_IFOOD, REGRA_UBER])
    expect(resultado).toEqual({ tipo: 'sem_correspondencia' })
  })

  it('correspondência única: só uma regra ativa casa com o texto', () => {
    const resultado = encontrarCorrespondencia('PAGAMENTO IFOOD SAO PAULO', [REGRA_IFOOD, REGRA_UBER])
    expect(resultado).toEqual({ tipo: 'correspondencia_unica', categoria: 'Alimentação', subcategoria: 'Restaurante', regraId: 1, regraVersao: 1 })
  })

  it('correspondência é case-insensitive (palavra-chave normalizada vs texto observado)', () => {
    const resultado = encontrarCorrespondencia('pagamento ifood sao paulo', [REGRA_IFOOD])
    expect(resultado.tipo).toBe('correspondencia_unica')
  })

  it('duas regras casam mas resolvem para o MESMO alvo: ainda é correspondência única, não conflito', () => {
    const resultado = encontrarCorrespondencia('IFOOD UBER EATS RESTAURANTE', [REGRA_IFOOD, REGRA_UBER_EATS])
    expect(resultado.tipo).toBe('correspondencia_unica')
    if (resultado.tipo === 'correspondencia_unica') {
      expect(resultado.categoria).toBe('Alimentação')
      expect(resultado.subcategoria).toBe('Restaurante')
    }
  })

  it('conflito: duas regras casam e resolvem para alvos DISTINTOS — nunca decide sozinho', () => {
    const resultado = encontrarCorrespondencia('UBER EATS RESTAURANTE', [REGRA_UBER, REGRA_UBER_EATS])
    expect(resultado.tipo).toBe('conflito')
    if (resultado.tipo === 'conflito') {
      expect(resultado.candidatos).toHaveLength(2)
      expect(resultado.candidatos.map((c) => c.regraId).sort()).toEqual([2, 3])
    }
  })

  it('lista de regras ativas vazia nunca corresponde a nada', () => {
    expect(encontrarCorrespondencia('QUALQUER TEXTO', [])).toEqual({ tipo: 'sem_correspondencia' })
  })
})
