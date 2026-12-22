import { describe, expect, it } from 'vitest'
import { paraNumeroMoeda, paraNumeroPercentual, PADRAO_CLASSE_ATIVO, PADRAO_CABECALHO_XP } from '../../../../app/ingestion/xp-posicao/estrutura.js'

describe('xp-posicao/estrutura — parsers numéricos', () => {
  it('paraNumeroMoeda: "R$ 12.794,89" -> 12794.89', () => {
    expect(paraNumeroMoeda('R$ 12.794,89')).toBeCloseTo(12794.89)
  })

  it('paraNumeroPercentual: "59,47%" -> 59.47; "0%" -> 0', () => {
    expect(paraNumeroPercentual('59,47%')).toBeCloseTo(59.47)
    expect(paraNumeroPercentual('0%')).toBe(0)
  })

  it('PADRAO_CLASSE_ATIVO reconhece "100% | Alternativos"', () => {
    const match = PADRAO_CLASSE_ATIVO.exec('100% | Alternativos')
    expect(match?.[1]).toBe('Alternativos')
  })

  it('PADRAO_CABECALHO_XP extrai conta e data da posição', () => {
    const match = PADRAO_CABECALHO_XP.exec('Conta: 11491417 | Data da consulta: 27/08/2026 | Data da Posição Histórica: 31/03/2026')
    expect(match?.[1]).toBe('11491417')
    expect(match?.[2]).toBe('31/03/2026')
  })
})
